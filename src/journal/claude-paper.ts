/**
 * Claude's own paper account: for one month Claude picks what to buy and when to sell with
 * pretend money, and this file does all the arithmetic. It is an experiment the owner asked
 * for, kept apart from every other record, and nothing here is owned by anyone.
 *
 * Claude decides only WHAT to buy or sell and says why. How many shares, where the stop is
 * and how it follows the price are worked out here, the same way every time. Trades happen
 * at the price seen at that moment, never at an earlier one, and pay costs both ways.
 */

import type { ClaudePaperConfig, CostConfig } from "../config.ts";
import { commission } from "../core/fills.ts";
import { atr, averageDollarVolume, type Bar, valueAt } from "../core/indicators.ts";
import { planStop, sizePosition, type SizingConstraint } from "../core/risk.ts";
import { splitRatio } from "./trend-paper.ts";

const DAY = 86_400_000;

export type AssetKind = "stock" | "coin";

/** What one stock or coin costs now. For a stock outside trading hours it is the last session's. */
export interface Quote {
  name: string | null;
  price: number;
  /** The day the price belongs to: the New York date for a stock, the UTC date for a coin. */
  day: string;
  open: number;
  low: number;
  /** Whether it can be traded at this moment. */
  trading: boolean;
}

export interface DayBar extends Bar {
  day: string;
}

export interface AssetMarket {
  quote: Quote;
  /** Finished days only, oldest first. */
  bars: readonly DayBar[];
}

export interface ClaudeHolding {
  /** Such as NASDAQ:NVDA, or COIN:ETH. */
  symbol: string;
  name: string | null;
  kind: AssetKind;
  shares: number;
  /** Price paid per share, slippage and a coin's fee included. */
  entryPrice: number;
  entryAt: number;
  entryDay: string;
  /** Everything paid, commission included. */
  paid: number;
  firstStop: number;
  stop: number;
  /** The highest finished close since the purchase; the stop follows it. */
  highClose: number;
  price: number;
  pricedAt: number;
  /** How far the prices were already looked at: a low seen before the purchase or the last check is not a new one. */
  seen: { day: string; low: number };
  /** A finished close as it was when bought, to notice a share split. */
  reference: { time: number; close: number };
  limitedBy: SizingConstraint;
  why: string;
  plan: string;
  sources: string[];
}

export interface ClaudeTrade {
  symbol: string;
  name: string | null;
  kind: AssetKind;
  shares: number;
  entryPrice: number;
  entryAt: number;
  exitPrice: number;
  exitAt: number;
  exitDay: string;
  by: "stop" | "decision";
  why: string;
  whyBought: string;
  profit: number;
  profitPct: number;
}

export interface ClaudePoint {
  at: number;
  day: string;
  equity: number;
  cash: number;
  spy: number;
  btc: number;
}

export interface ClaudePaper {
  version: 1;
  startedAt: number;
  endsAt: number;
  startingCash: number;
  cash: number;
  holdings: ClaudeHolding[];
  trades: ClaudeTrade[];
  /** One value per UTC day, the last one seen; the first one is the start. */
  points: ClaudePoint[];
}

export interface BuyDecision {
  symbol: string;
  why: string;
  plan: string;
  sources: string[];
}

export interface IndexPrices {
  spy: number;
  btc: number;
}

export const kindOf = (symbol: string): AssetKind => (symbol.startsWith("COIN:") ? "coin" : "stock");
const utcDay = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

export function openClaudePaper(prices: IndexPrices, rules: ClaudePaperConfig, now: number): ClaudePaper {
  const cash = rules.startingCash;
  return { version: 1, startedAt: now, endsAt: now + rules.days * DAY, startingCash: cash, cash, holdings: [], trades: [], points: [{ at: now, day: utcDay(now), equity: cash, cash, ...prices }] };
}

export const claudeEquity = (paper: ClaudePaper): number => paper.cash + paper.holdings.reduce((sum, h) => sum + h.shares * h.price, 0);

/** What a sale brings per share or coin, and the commission on top. */
function saleOf(h: Pick<ClaudeHolding, "kind" | "symbol" | "shares">, price: number, rules: ClaudePaperConfig, costs: CostConfig): { price: number; fee: number } {
  if (h.kind === "coin") return { price: price * (1 - coinCost(h.symbol, rules) / 100), fee: 0 };
  return { price: price * (1 - costs.slippagePct / 100), fee: commission(h.shares, costs) };
}

const coinCost = (symbol: string, rules: ClaudePaperConfig): number => (symbol === "COIN:BTC" ? rules.bitcoinCostPct : rules.coinCostPct);

function closeHolding(paper: ClaudePaper, h: ClaudeHolding, at: { price: number; day: string; now: number }, by: ClaudeTrade["by"], why: string, rules: ClaudePaperConfig, costs: CostConfig): ClaudePaper {
  const sale = saleOf(h, at.price, rules, costs);
  const received = Math.max(0, h.shares * sale.price - sale.fee);
  const trade: ClaudeTrade = {
    symbol: h.symbol, name: h.name, kind: h.kind, shares: h.shares, entryPrice: h.entryPrice, entryAt: h.entryAt,
    exitPrice: sale.price, exitAt: at.now, exitDay: at.day, by, why, whyBought: h.why, profit: received - h.paid, profitPct: (received / h.paid - 1) * 100,
  };
  return { ...paper, cash: paper.cash + received, holdings: paper.holdings.filter((x) => x.symbol !== h.symbol), trades: [...paper.trades, trade] };
}

/** The price a stop sold at since the last look, or null when it was not reached. */
function stopFill(h: ClaudeHolding, m: AssetMarket): { price: number; day: string } | null {
  const finished = m.bars.filter((b) => b.day >= h.seen.day);
  const running = finished.some((b) => b.day === m.quote.day) || m.quote.day < h.seen.day ? [] : [m.quote];
  for (const b of [...finished, ...running]) {
    if (b.low > h.stop) continue;
    // On the day of the last look the open and the lows seen by then were before it. The stop was
    // reached since when the low is a new one, or the price has crossed from above the stop to below.
    if (b.day === h.seen.day) {
      const latest = "close" in b ? b.close : b.price;
      if (b.low < h.seen.low || (h.price > h.stop && latest <= h.stop)) return { price: h.stop, day: b.day };
      continue;
    }
    // A price that opens below the stop sells at that open, which is worse than the stop.
    return { price: Math.min(b.open, h.stop), day: b.day };
  }
  return null;
}

/** Rewrites a holding after a share split, leaving its value unchanged. */
function afterSplit(h: ClaudeHolding, bars: readonly DayBar[]): ClaudeHolding {
  const r = splitRatio(bars, h.reference.time, h.reference.close);
  if (r === 1) return h;
  return {
    ...h, shares: h.shares / r, entryPrice: h.entryPrice * r, firstStop: h.firstStop * r, stop: h.stop * r, highClose: h.highClose * r, price: h.price * r,
    seen: { ...h.seen, low: h.seen.low * r }, reference: { ...h.reference, close: h.reference.close * r },
  };
}

export interface CheckResult {
  paper: ClaudePaper;
  /** What happened by itself since the last look, in words. */
  events: string[];
}

/** Sells what fell to its stop since the last look, values the rest and lets the stops follow. */
export function checkClaudePaper(paper: ClaudePaper, markets: ReadonlyMap<string, AssetMarket>, rules: ClaudePaperConfig, costs: CostConfig, now: number): CheckResult {
  let next = paper;
  const events: string[] = [];
  for (const stored of paper.holdings) {
    const m = markets.get(stored.symbol);
    if (m === undefined) {
      events.push(`${stored.symbol}: no price could be read, so it keeps its last value and its stop was not checked`);
      continue;
    }
    const h = afterSplit(stored, m.bars);
    if (h !== stored) events.push(`${h.symbol}: a share split was carried over; the value did not change`);
    next = { ...next, holdings: next.holdings.map((x) => (x.symbol === h.symbol ? h : x)) };

    const hit = stopFill(h, m);
    if (hit !== null) {
      next = closeHolding(next, h, { ...hit, now }, "stop", `The price fell to the stop at ${h.stop.toFixed(4)}`, rules, costs);
      events.push(`${h.symbol}: sold by its stop on ${hit.day} at ${hit.price.toFixed(4)}`);
      continue;
    }

    const since = m.bars.filter((b) => b.day >= h.entryDay);
    const highClose = Math.max(h.highClose, ...since.map((b) => b.close));
    const range = valueAt(atr(m.bars, rules.atrDays), m.bars.length - 1);
    const follow = range === null ? h.stop : highClose - rules.trailAtr * range;
    const stop = Math.max(h.stop, follow);
    const seen = m.quote.day >= h.seen.day ? { day: m.quote.day, low: m.quote.day === h.seen.day ? Math.min(h.seen.low, m.quote.low) : m.quote.low } : h.seen;
    const valued: ClaudeHolding = { ...h, highClose, stop, price: m.quote.price, pricedAt: now, seen };
    next = { ...next, holdings: next.holdings.map((x) => (x.symbol === h.symbol ? valued : x)) };
    if (stop > h.stop) events.push(`${h.symbol}: the stop followed the price up, from ${h.stop.toFixed(4)} to ${stop.toFixed(4)}`);
    // The raised stop can already be above the price: it is sold now, at today's price, not at the stop.
    if (m.quote.trading && m.quote.price <= stop) {
      next = closeHolding(next, valued, { price: m.quote.price, day: m.quote.day, now }, "stop", `The price is below the raised stop at ${stop.toFixed(4)}`, rules, costs);
      events.push(`${h.symbol}: sold at ${m.quote.price.toFixed(4)}, below its raised stop`);
    }
  }
  return { paper: next, events };
}

/** Money lost if every stop were reached now, in percent of the account. */
export function openRiskPct(paper: ClaudePaper): number {
  const risk = paper.holdings.reduce((sum, h) => sum + h.shares * Math.max(0, h.price - h.stop), 0);
  return (risk / claudeEquity(paper)) * 100;
}

function requireText(value: string, what: string): void {
  if (value.trim().length < 20) throw new Error(`${what} is missing: every decision needs its reason in words`);
}

/** Buys at the current price. `riskFactor` is below 1 while the market is weak. */
export function buyForClaude(paper: ClaudePaper, d: BuyDecision, m: AssetMarket, riskFactor: number, rules: ClaudePaperConfig, costs: CostConfig, now: number): ClaudePaper {
  requireText(d.why, "why");
  requireText(d.plan, "plan");
  if (d.sources.length === 0) throw new Error("a purchase needs at least one source");
  if (now >= paper.endsAt) throw new Error("the month is over, so nothing new is bought");
  if (!m.quote.trading) throw new Error("its market is closed now, so there is no price to buy at");
  if (paper.holdings.some((h) => h.symbol === d.symbol)) throw new Error("it is already held");
  if (paper.holdings.length >= rules.maxHoldings) throw new Error(`there are already ${rules.maxHoldings} holdings, the most allowed`);
  const kind = kindOf(d.symbol);
  const last = m.bars[m.bars.length - 1];
  const range = valueAt(atr(m.bars, rules.atrDays), m.bars.length - 1);
  const traded = valueAt(averageDollarVolume(m.bars), m.bars.length - 1);
  if (last === undefined || range === null || traded === null) throw new Error("too few past prices to work out a stop");

  const equity = claudeEquity(paper);
  const coins = paper.holdings.filter((h) => h.kind === "coin").reduce((sum, h) => sum + h.shares * h.price, 0);
  const room = kind === "coin" ? Math.max(0, (equity * rules.maxCoinsPct) / 100 - coins) : Number.POSITIVE_INFINITY;
  const entryPrice = m.quote.price * (1 + (kind === "coin" ? coinCost(d.symbol, rules) : costs.slippagePct) / 100);
  const { stop } = planStop({ entry: entryPrice, atr: range, side: "long", atrMultiple: rules.stopAtr, minStopPct: rules.minStopPct, maxStopPct: rules.maxStopPct });
  // The commission is kept aside first, so the account can never go below zero.
  const aside = kind === "coin" ? 0 : commission(paper.cash / entryPrice, costs);
  const size = sizePosition({
    equity, riskPerTradePct: rules.riskPerTradePct * riskFactor, entry: entryPrice, stop, side: "long", maxPositionPct: rules.maxHoldingPct,
    buyingPowerLeft: Math.min(Math.max(0, paper.cash - aside), room), maxPortfolioHeatPct: rules.maxOpenRiskPct, currentHeatPct: openRiskPct(paper),
    advDollar: traded, maxAdvParticipationPct: rules.maxVolumeSharePct, lotSize: kind === "coin" ? rules.coinLot : rules.stockLot,
  });
  if (size.rejectedReason !== undefined) throw new Error(size.rejectedReason);
  const paid = size.shares * entryPrice + (kind === "coin" ? 0 : commission(size.shares, costs));
  const holding: ClaudeHolding = {
    symbol: d.symbol, name: m.quote.name, kind, shares: size.shares, entryPrice, entryAt: now, entryDay: m.quote.day, paid, firstStop: stop, stop,
    highClose: m.quote.price, price: m.quote.price, pricedAt: now, seen: { day: m.quote.day, low: m.quote.low }, reference: { time: last.time, close: last.close },
    limitedBy: size.constraint, why: d.why, plan: d.plan, sources: d.sources,
  };
  return { ...paper, cash: paper.cash - paid, holdings: [...paper.holdings, holding] };
}

/** Sells all of a holding at the current price. */
export function sellForClaude(paper: ClaudePaper, symbol: string, why: string, m: AssetMarket, rules: ClaudePaperConfig, costs: CostConfig, now: number): ClaudePaper {
  requireText(why, "why");
  const h = paper.holdings.find((x) => x.symbol === symbol);
  if (h === undefined) throw new Error("it is not held");
  if (!m.quote.trading) throw new Error("its market is closed now, so there is no price to sell at");
  return closeHolding(paper, h, { price: m.quote.price, day: m.quote.day, now }, "decision", why, rules, costs);
}

/** Notes today's value next to the S&P 500 fund and Bitcoin; the last look of a day counts. The start is never replaced. */
export function notePoint(paper: ClaudePaper, prices: IndexPrices, now: number): ClaudePaper {
  const point: ClaudePoint = { at: now, day: utcDay(now), equity: claudeEquity(paper), cash: paper.cash, ...prices };
  const kept = paper.points.filter((p, i) => i === 0 || p.day !== point.day);
  return { ...paper, points: [...kept, point] };
}

export interface ClaudeResult {
  equity: number;
  returnPct: number;
  /** The same money left in the S&P 500 fund or in Bitcoin since the start, without dividends or costs. */
  spyPct: number;
  btcPct: number;
  /** The deepest fall from a high, over the values noted once a day. */
  deepestFallPct: number;
  won: number;
  lost: number;
  openRiskPct: number;
}

export function claudeResult(paper: ClaudePaper): ClaudeResult {
  const first = paper.points[0] as ClaudePoint;
  const last = paper.points[paper.points.length - 1] as ClaudePoint;
  let high = Number.NEGATIVE_INFINITY;
  let deepest = 0;
  for (const p of paper.points) {
    high = Math.max(high, p.equity);
    deepest = Math.min(deepest, p.equity / high - 1);
  }
  const equity = claudeEquity(paper);
  return {
    equity,
    returnPct: (equity / paper.startingCash - 1) * 100,
    spyPct: (last.spy / first.spy - 1) * 100,
    btcPct: (last.btc / first.btc - 1) * 100,
    deepestFallPct: deepest * 100,
    won: paper.trades.filter((t) => t.profit > 0).length,
    lost: paper.trades.filter((t) => t.profit <= 0).length,
    openRiskPct: openRiskPct(paper),
  };
}
