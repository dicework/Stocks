import { describe, it } from "node:test";

import { type AppConfig, DEFAULT_CONFIG } from "../config.ts";
import type { Bar } from "../core/indicators.ts";
import { closeTo, equal, greaterThan, lessThan } from "../core/testing.ts";
import { type BacktestSymbol, runBacktest } from "./engine.ts";

const DAY = 86_400_000;
const T0 = Date.UTC(2024, 0, 2, 14, 30);

function walk(n: number, seed: number, drift: number): Bar[] {
  let s = seed;
  const next = (): number => {
    s = (1_664_525 * s + 1_013_904_223) % 4_294_967_296;
    return s / 4_294_967_296;
  };
  const bars: Bar[] = [];
  let price = 30 + seed;
  for (let i = 0; i < n; i++) {
    const open = price * (1 + (next() - 0.5) * 0.004);
    price = Math.max(1, price * (1 + drift + (next() - 0.5) * 0.03));
    bars.push({
      time: T0 + i * DAY,
      open,
      high: Math.max(open, price) * (1 + next() * 0.01),
      low: Math.min(open, price) * (1 - next() * 0.01),
      close: price,
      volume: Math.round(2_000_000 + next() * 3_000_000),
    });
  }
  return bars;
}

function universe(count: number, n = 420): BacktestSymbol[] {
  return Array.from({ length: count }, (_, i) => ({
    symbol: `S${i}`,
    industry: `Industry ${i}`,
    sector: `Sector ${i % 6}`,
    bars: walk(n, i + 1, 0.0006 + (i % 5) * 0.0004),
  }));
}

const config: AppConfig = DEFAULT_CONFIG;

describe("runBacktest", () => {
  const result = runBacktest(universe(25), walk(420, 777, 0.0004), config);

  it("trades on the synthetic universe", () => {
    greaterThan(result.trades.length, 5);
  });

  it("balances: final equity is the start plus every trade's net profit", () => {
    const pnl = result.trades.reduce((acc, t) => acc + t.pnl, 0);
    const final = result.equity[result.equity.length - 1]?.equity;
    closeTo(final, config.risk.equity + pnl, 6);
  });

  it("never holds more positions or risk than the limits allow", () => {
    // Replay the trade list: at any moment the overlap must respect maxOpenPositions.
    const events = result.trades.flatMap((t) => [
      { time: t.entryTime, delta: 1 },
      { time: t.exitTime, delta: -1 },
    ]);
    events.sort((a, b) => a.time - b.time || a.delta - b.delta);
    let live = 0;
    for (const e of events) {
      live += e.delta;
      lessThan(live, config.risk.maxOpenPositions + 1);
    }
  });

  it("enters only after the signal bar and never before the test window", () => {
    const firstTestBar = T0 + 252 * DAY;
    for (const t of result.trades) {
      greaterThan(t.entryTime, firstTestBar);
      equal(t.exitTime >= t.entryTime, true);
    }
  });

  it("charges costs on every trade", () => {
    // With slippage on, an exit exactly at the stop must lose slightly more than 1R.
    for (const t of result.trades.filter((x) => x.exitReason === "stop")) lessThan(t.r, -1);
  });

  it("compares against buy-and-hold of the benchmark over the same window", () => {
    equal(result.benchmarkEquity.length, result.equity.length);
    closeTo(result.benchmarkEquity[0]?.equity, config.risk.equity, 9);
  });

  it("trades the same whether or not the live news check may affect decisions", () => {
    // History carries no news, so the news gate must not reach the backtest.
    const gated = runBacktest(universe(25), walk(420, 777, 0.0004), { ...config, funnel: { ...config.funnel, jevAffectsRanking: true } });
    equal(gated.trades.length, result.trades.length);
    for (let i = 0; i < result.trades.length; i++) closeTo(gated.trades[i]?.pnl, result.trades[i]!.pnl, 9);
  });

  it("reports its own limitations", () => {
    greaterThan(result.caveats.length, 2);
  });

  it("gives identical results when future bars are appended", () => {
    // No look-ahead at the portfolio level: extending history must not change any
    // trade that closed before the original end.
    const longer = runBacktest(
      universe(25, 460),
      walk(460, 777, 0.0004),
      config,
    );
    const cutoff = T0 + 400 * DAY;
    const before = (list: typeof result.trades) => list.filter((t) => t.exitTime < cutoff && t.exitReason !== "end-of-test");
    const a = before(result.trades);
    const b = before(longer.trades);
    equal(b.length, a.length);
    for (let i = 0; i < a.length; i++) {
      equal(b[i]?.symbol, a[i]?.symbol);
      closeTo(b[i]?.pnl, a[i]!.pnl, 9);
    }
  });

  it("runs the correction rules with the same guarantee: future bars change nothing already closed", () => {
    const dip = runBacktest(universe(25), walk(420, 777, 0.0004), config, "dip");
    const longer = runBacktest(universe(25, 460), walk(460, 777, 0.0004), config, "dip");
    equal(dip.kind, "dip");
    const cutoff = T0 + 400 * DAY;
    const before = (list: typeof dip.trades) => list.filter((t) => t.exitTime < cutoff && t.exitReason !== "end-of-test");
    const a = before(dip.trades);
    const b = before(longer.trades);
    greaterThan(a.length, 0);
    equal(b.length, a.length);
    for (let i = 0; i < a.length; i++) {
      equal(b[i]?.symbol, a[i]?.symbol);
      closeTo(b[i]?.pnl, a[i]!.pnl, 9);
    }
  });

  it("refuses a benchmark too short to warm up", () => {
    let threw = false;
    try {
      runBacktest(universe(2, 200), walk(200, 1, 0), config);
    } catch {
      threw = true;
    }
    equal(threw, true);
  });
});
