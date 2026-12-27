/**
 * A deliberately small backtest of the technical layer.
 *
 * What it tests: the deterministic engine (scores, setups, stops, targets, sizing,
 * joint portfolio limits) on about a year of daily bars, with the same decision
 * and fill code the live scan and journal use.
 *
 * What it does NOT test, on purpose:
 *   - Fundamentals. Growth estimates are today's snapshot; there is no history of
 *     what analysts expected on each past date, so using them would be look-ahead.
 *   - Jev and Claude. Both were trained on data that includes these years; asking
 *     them about 2025 is asking someone who has read the answers. Only the forward
 *     paper journal can test them honestly.
 *
 * Remaining biases, reported with every run: the universe is today's large liquid
 * names (delisted and shrunken ones are missing), and one year covers a single
 * market regime at best. It simulates a cash account whatever leverage is
 * configured: margin interest is not modelled, and borrowing would flatter it.
 */

import { type AppConfig, configFor, type Strategy } from "../config.ts";
import { commission, financingCost, nightsHeld, simulateEntry, simulateExit } from "../core/fills.ts";
import { type Bar, sma, valueAt } from "../core/indicators.ts";
import { type ClosedTrade, type EquityPoint, performanceReport, type PerformanceReport } from "../core/metrics.ts";
import type { Fundamentals } from "../data/types.ts";
import { decide, type MarketRegime, type PortfolioState, withPosition } from "../engine/decision.ts";
import { analyzeDipAt, type DipSeries, prepareDip } from "../engine/dip.ts";
import { summarizeGates, technicalGates } from "../engine/filters.ts";
import { analyzeAt, indexAtOrBefore, prepareTechnical, type PreparedSeries, requiredBars } from "../engine/technical.ts";

export interface BacktestSymbol {
  symbol: string;
  industry: string | null;
  sector: string | null;
  bars: Bar[];
}

interface Prepared extends BacktestSymbol {
  series: PreparedSeries;
  /** Only for the correction strategy. */
  dip: DipSeries | null;
}

interface OpenPosition {
  symbol: string;
  industry: string | null;
  sector: string | null;
  shares: number;
  stop: number;
  target: number;
  entryPrice: number;
  entryFill: number;
  entryTime: number;
  entryIndex: number;
}

interface PendingEntry {
  symbol: string;
  industry: string | null;
  sector: string | null;
  shares: number;
  stop: number;
  target: number;
  maxEntry: number;
}

export interface BacktestResult {
  /** Which strategy's rules were tested. */
  kind: Strategy;
  from: string;
  to: string;
  symbols: number;
  strategy: PerformanceReport;
  benchmark: PerformanceReport;
  trades: ClosedTrade[];
  equity: EquityPoint[];
  benchmarkEquity: EquityPoint[];
  exposurePct: number;
  cancelledEntries: number;
  caveats: string[];
}

const iso = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

/** A fundamentals record with nothing in it: the backtest must not see today's estimates. */
function blankFundamentals(s: BacktestSymbol, time: number): Fundamentals {
  return {
    symbol: s.symbol,
    providerSymbol: s.symbol,
    isin: null,
    name: null,
    exchange: null,
    sector: s.sector,
    industry: s.industry,
    price: null,
    marketCap: null,
    avgVolume: null,
    epsGrowthFwdPct: null,
    salesGrowthFwdPct: null,
    epsGrowthNext5YPct: null,
    salesGrowthNext5YPct: null,
    fiscalYearReported: null,
    epsGrowthTtmPct: null,
    salesGrowthTtmPct: null,
    grossMarginPct: null,
    operatingMarginPct: null,
    netMarginPct: null,
    returnOnEquityPct: null,
    debtToEquity: null,
    freeCashFlow: null,
    peRatio: null,
    forwardPeRatio: null,
    pegRatio: null,
    priceTarget: null,
    earningsDate: null,
    reference: null,
    asOf: time,
  };
}

/** Index of the bar stamped exactly `time`, or -1 when the symbol did not trade that day. */
function exactIndex(bars: readonly Bar[], time: number): number {
  const i = indexAtOrBefore(bars, time);
  return i >= 0 && (bars[i] as Bar).time === time ? i : -1;
}

export function runBacktest(
  universe: BacktestSymbol[],
  benchmark: Bar[],
  settings: AppConfig,
  strategy: Strategy = "momentum",
): BacktestResult {
  const rules = configFor(settings, strategy);
  // Past news is never checked (see above), so the live news gate is off here; left on, it would hold back every trade.
  const config: AppConfig = {
    ...rules,
    risk: { ...rules.risk, leverage: 1 },
    funnel: { ...rules.funnel, jevAffectsRanking: false },
  };
  const warmup = requiredBars(config.technical);
  if (benchmark.length <= warmup + 20) {
    throw new Error(`Backtest needs more than ${warmup + 20} benchmark bars, got ${benchmark.length}`);
  }

  const prepared: Prepared[] = universe
    .filter((s) => s.bars.length > warmup)
    .map((s) => ({
      ...s,
      series: prepareTechnical(s.bars, config.technical),
      dip: strategy === "dip" ? prepareDip(s.bars, config.dip) : null,
    }));
  const analyze = (p: Prepared, benchmarkSoFar: readonly Bar[], i: number) =>
    p.dip === null
      ? analyzeAt(p.symbol, p.bars, p.series, benchmarkSoFar, config.technical, i)
      : analyzeDipAt(p.symbol, p.bars, p.series, p.dip, benchmarkSoFar, config.technical, config.dip, i);
  const regimeSma = sma(
    benchmark.map((b) => b.close),
    config.regime.smaPeriod,
  );

  const start = config.risk.equity;
  let cash = start;
  const open: OpenPosition[] = [];
  let pending: PendingEntry[] = [];
  const trades: ClosedTrade[] = [];
  const equity: EquityPoint[] = [];
  let cancelledEntries = 0;
  let daysInvested = 0;

  const closeAt = (p: Prepared, time: number): number | null => {
    const i = exactIndex(p.bars, time);
    return i < 0 ? null : (p.bars[i] as Bar).close;
  };
  const bySymbol = new Map(prepared.map((p) => [p.symbol, p]));

  const exitPosition = (pos: OpenPosition, price: number, time: number, reason: string): void => {
    const slip = config.costs.slippagePct / 100;
    const exitFill = price * (1 - slip);
    const fees = commission(pos.shares, config.costs);
    const financing = financingCost(pos.shares * pos.entryFill, nightsHeld(pos.entryTime, time), config.costs);
    cash += pos.shares * exitFill - fees - financing;
    // Round-trip P&L net of both commissions, both slippages and any financing.
    const pnl = pos.shares * (exitFill - pos.entryFill) - 2 * fees - financing;
    trades.push({
      symbol: pos.symbol,
      entryTime: pos.entryTime,
      exitTime: time,
      entry: pos.entryFill,
      exit: exitFill,
      stop: pos.stop,
      shares: pos.shares,
      side: "long",
      pnl,
      r: pnl / (pos.shares * (pos.entryFill - pos.stop)),
      exitReason: reason,
    });
  };

  for (let t = warmup; t < benchmark.length; t++) {
    const day = benchmark[t] as Bar;

    // 1. Yesterday's signals fill at today's open, then face today's range.
    for (const entry of pending) {
      const p = bySymbol.get(entry.symbol);
      const i = p === undefined ? -1 : exactIndex(p.bars, day.time);
      if (p === undefined || i < 0) {
        cancelledEntries += 1;
        continue;
      }
      const bar = p.bars[i] as Bar;
      const fill = simulateEntry(bar, { stop: entry.stop, target: entry.target, maxEntry: entry.maxEntry });
      const entryFill = fill.filled ? fill.price * (1 + config.costs.slippagePct / 100) : 0;
      const cost = entry.shares * entryFill + commission(entry.shares, config.costs);
      if (!fill.filled || cost > cash || entryFill <= entry.stop) {
        cancelledEntries += 1;
        continue;
      }
      cash -= cost;
      open.push({ ...entry, entryPrice: fill.price, entryFill, entryTime: bar.time, entryIndex: t });
    }
    pending = [];

    // 2. Exits on today's bar.
    for (let k = open.length - 1; k >= 0; k--) {
      const pos = open[k] as OpenPosition;
      const p = bySymbol.get(pos.symbol) as Prepared;
      const i = exactIndex(p.bars, day.time);
      if (i < 0) continue;
      const bar = p.bars[i] as Bar;
      let exit: { price: number; reason: string } | null = simulateExit(bar, pos.stop, pos.target, pos.entryIndex === t);
      if (exit === null && t - pos.entryIndex + 1 >= config.journal.maxHoldingDays) exit = { price: bar.close, reason: "time" };
      if (exit !== null) {
        exitPosition(pos, exit.price, bar.time, exit.reason);
        open.splice(k, 1);
      }
    }

    // 3. Mark to market at the close.
    let marked = cash;
    for (const pos of open) {
      const close = closeAt(bySymbol.get(pos.symbol) as Prepared, day.time);
      marked += pos.shares * (close ?? pos.entryPrice);
    }
    equity.push({ time: day.time, equity: marked });
    if (open.length > 0) daysInvested += 1;

    // 4. Tonight's signals, for tomorrow's open. None on the last bar.
    if (t === benchmark.length - 1) break;
    const regimeLevel = valueAt(regimeSma, t);
    const regime: MarketRegime = regimeLevel !== null && day.close < regimeLevel ? "defensive" : "healthy";

    let portfolio: PortfolioState = {
      equity: marked,
      currentHeatPct: 0,
      openPositions: 0,
      heldSymbols: new Set(),
      openNotional: 0,
      industryCounts: new Map(),
      sectorCounts: new Map(),
    };
    for (const pos of open) {
      const riskPct = ((pos.shares * Math.max(0, pos.entryFill - pos.stop)) / marked) * 100;
      const notional = pos.shares * (closeAt(bySymbol.get(pos.symbol) as Prepared, day.time) ?? pos.entryPrice);
      portfolio = withPosition(portfolio, { symbol: pos.symbol, riskPct, notional, industry: pos.industry, sector: pos.sector });
    }

    // Relative strength never reads a benchmark bar later than the stock's own bar,
    // but slicing makes "nothing after today" true by construction.
    const benchmarkSoFar = benchmark.slice(0, t + 1);
    const signals = prepared
      .map((p) => {
        const i = exactIndex(p.bars, day.time);
        if (i < 0) return null;
        const technical = analyze(p, benchmarkSoFar, i);
        if (technical === null) return null;
        return { p, technical };
      })
      .filter((x): x is NonNullable<typeof x> => x !== null)
      .sort((a, b) => b.technical.score - a.technical.score);

    for (const { p, technical } of signals) {
      const filters = summarizeGates(technicalGates(technical.snapshot, config.hardFilters));
      const decision = decide(
        { fundamentals: blankFundamentals(p, day.time), technical, filters, jev: null, regime, portfolio, now: day.time },
        config,
      );
      if (decision.status !== "ready" || decision.plan === null) continue;
      pending.push({
        symbol: p.symbol,
        industry: p.industry,
        sector: p.sector,
        shares: decision.plan.shares,
        stop: decision.plan.stop,
        target: decision.plan.target1,
        maxEntry: decision.plan.maxEntry,
      });
      portfolio = withPosition(portfolio, {
        symbol: p.symbol,
        riskPct: decision.plan.riskPct,
        notional: decision.plan.positionValue,
        industry: p.industry,
        sector: p.sector,
      });
    }
  }

  // Close anything still open at the last close so every trade is counted.
  const last = benchmark[benchmark.length - 1] as Bar;
  for (const pos of open.splice(0)) {
    const close = closeAt(bySymbol.get(pos.symbol) as Prepared, last.time) ?? pos.entryPrice;
    exitPosition(pos, close, last.time, "end-of-test");
  }
  if (equity.length > 0) (equity[equity.length - 1] as EquityPoint).equity = cash;

  const first = benchmark[warmup] as Bar;
  const benchmarkEquity = benchmark.slice(warmup).map((b) => ({ time: b.time, equity: (start * b.close) / first.close }));

  return {
    kind: strategy,
    from: iso(first.time),
    to: iso(last.time),
    symbols: prepared.length,
    strategy: performanceReport(equity, trades),
    benchmark: performanceReport(benchmarkEquity, []),
    trades,
    equity,
    benchmarkEquity,
    exposurePct: equity.length === 0 ? 0 : (daysInvested / equity.length) * 100,
    cancelledEntries,
    caveats: [
      "Technical rules only: fundamental filters, Jev and Claude are excluded because they cannot be evaluated without hindsight.",
      ...(strategy === "dip"
        ? ["The news check that skips corrections caused by bad news cannot be tested on history, so every correction the chart rules allow is taken here."]
        : []),
      "The universe is today's large, liquid stocks; companies that shrank or were delisted are missing, which flatters results.",
      `One test window (${iso(first.time)} to ${iso(last.time)}) is roughly one market regime; it says little about others.`,
      "Fills assume the next open with slippage and commission; real fills on gaps can be worse.",
    ],
  };
}
