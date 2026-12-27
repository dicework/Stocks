/**
 * The Gold mines paper record: does an equal small stake in each pick beat the same
 * money put into the S&P 500 fund on the same day?
 *
 * Every pick carries its own comparison, so idle money and the day it was bought cannot
 * flatter or hurt the result. Simulated money only; nothing here is owned by anyone.
 *
 * Unclear cases are settled against the picks: they buy and sell at the first open after
 * the decision and pay slippage and commission, the index pays neither. Dividends are left
 * out for both. Parts of a share are allowed, because the question is whether the picks are
 * good, not whether a share fits the stake.
 */

import type { CostConfig, GoldConfig } from "../config.ts";
import { commission, financingCost, nightsHeld } from "../core/fills.ts";
import type { Bar } from "../core/indicators.ts";
import type { GoldCandidate } from "../engine/gold.ts";
import { splitRatio } from "./trend-paper.ts";

const DAY = 86_400_000;
const YEAR = 365 * DAY;

interface GoldOrder {
  symbol: string;
  providerSymbol: string;
  placedAt: number;
}

export interface GoldBuy extends GoldOrder {
  side: "buy";
  name: string | null;
  sector: string;
  industry: string;
  score: number;
  /** Money to put in, commission included. */
  stake: number;
}

export interface GoldSell extends GoldOrder {
  side: "sell";
  reason: string;
}

export interface GoldPick {
  symbol: string;
  providerSymbol: string;
  name: string | null;
  sector: string;
  industry: string;
  score: number;
  stake: number;
  shares: number;
  entryPrice: number;
  entryTime: number;
  /** The last close it was valued at. */
  close: number;
  closeTime: number;
  /** What the same stake bought of the index fund at the same open. */
  indexShares: number;
  indexClose: number;
  /** Set once sold: what came back, and what the index money was worth at that moment. */
  exit: { time: number; price: number; reason: string; value: number; indexValue: number } | null;
}

export interface GoldPaper {
  version: 1;
  startedAt: number;
  orders: Array<GoldBuy | GoldSell>;
  picks: GoldPick[];
}

export const emptyGoldPaper = (now: number): GoldPaper => ({ version: 1, startedAt: now, orders: [], picks: [] });

/** Everything whose prices the record needs: open picks and waiting purchases. */
export function goldSymbols(paper: GoldPaper): string[] {
  return [...new Set([...paper.picks.filter((p) => p.exit === null), ...paper.orders].map((x) => x.providerSymbol))];
}

type Prices = ReadonlyMap<string, readonly Bar[]>;

/** Fills waiting orders and values every open pick at the last close. */
export function advanceGold(paper: GoldPaper, histories: Prices, index: readonly Bar[], rules: GoldConfig, costs: CostConfig): GoldPaper {
  const lastIndex = index[index.length - 1];
  if (lastIndex === undefined) throw new Error("the paper record needs the index's prices");
  const indexAt = new Map(index.map((b) => [b.time, b]));
  const slip = costs.slippagePct / 100;
  // An order is good for the next session only; later prices were not known to be acceptable.
  const fillBar = (o: GoldOrder): Bar | undefined => {
    const session = index.find((b) => b.time > o.placedAt);
    return session === undefined ? undefined : histories.get(o.providerSymbol)?.find((b) => b.time === session.time);
  };
  const sales = new Map(paper.orders.flatMap((o) => (o.side === "sell" ? [[o.symbol, o] as const] : [])));

  const finish = (p: GoldPick, time: number, open: number, indexPrice: number, reason: string): GoldPick => {
    const price = open * (1 - slip);
    const fees = commission(p.shares, costs) + financingCost(p.stake, nightsHeld(p.entryTime, time), costs);
    return { ...p, exit: { time, price, reason, value: Math.max(0, p.shares * price - fees), indexValue: p.indexShares * indexPrice } };
  };

  const picks = paper.picks.map((stored): GoldPick => {
    if (stored.exit !== null) return stored;
    const bars = histories.get(stored.providerSymbol) ?? [];
    const ratio = splitRatio(bars, stored.closeTime, stored.close);
    const indexRatio = splitRatio(index, stored.closeTime, stored.indexClose);
    const p: GoldPick = {
      ...stored,
      shares: stored.shares / ratio,
      entryPrice: stored.entryPrice * ratio,
      close: stored.close * ratio,
      indexShares: stored.indexShares / indexRatio,
      indexClose: stored.indexClose * indexRatio,
    };
    const sale = sales.get(p.symbol);
    if (sale !== undefined) {
      const bar = fillBar(sale);
      if (bar !== undefined) return finish(p, bar.time, bar.open, (indexAt.get(bar.time) as Bar).open, sale.reason);
    }
    // The newest close that also has an index close, so both sides are valued on the same day.
    const last = bars.findLast((b) => b.time >= p.closeTime && indexAt.has(b.time));
    const valued = last === undefined ? p : { ...p, close: last.close, closeTime: last.time, indexClose: (indexAt.get(last.time) as Bar).close };
    if (lastIndex.time - valued.closeTime > rules.noPriceDays * DAY) {
      return finish(valued, valued.closeTime, valued.close, valued.indexClose, `No price for ${rules.noPriceDays} days, usually because it was taken over`);
    }
    return valued;
  });

  for (const o of paper.orders) {
    if (o.side !== "buy" || picks.some((p) => p.exit === null && p.symbol === o.symbol)) continue;
    const bar = fillBar(o);
    if (bar === undefined) continue;
    const entryPrice = bar.open * (1 + slip);
    const shares = (o.stake - commission(o.stake / entryPrice, costs)) / entryPrice;
    const indexBar = indexAt.get(bar.time) as Bar;
    const last = (histories.get(o.providerSymbol) as readonly Bar[]).findLast((b) => indexAt.has(b.time)) as Bar;
    const { symbol, providerSymbol, name, sector, industry, score, stake } = o;
    picks.push({
      symbol, providerSymbol, name, sector, industry, score, stake, shares, entryPrice, entryTime: bar.time,
      close: last.close, closeTime: last.time, indexShares: stake / indexBar.open, indexClose: (indexAt.get(last.time) as Bar).close, exit: null,
    });
  }

  // What could not be filled yet keeps waiting; an order whose session has passed is dropped.
  const orders = paper.orders.filter((o) => index.every((b) => b.time <= o.placedAt));
  return { ...paper, picks, orders };
}

/** Replaces the waiting orders: sells what broke, then buys the best candidates there is room for. */
export function placeGoldOrders(paper: GoldPaper, candidates: readonly GoldCandidate[], broken: ReadonlyMap<string, string>, rules: GoldConfig, now: number): GoldPaper {
  const open = paper.picks.filter((p) => p.exit === null);
  const sells = open.flatMap((p): GoldSell[] => {
    const reason = broken.get(p.symbol);
    return reason === undefined ? [] : [{ side: "sell", symbol: p.symbol, providerSymbol: p.providerSymbol, placedAt: now, reason }];
  });
  const staying = open.filter((p) => !broken.has(p.symbol));
  const recent = paper.picks.filter((p) => now - p.entryTime < 30 * DAY).length;
  const room = Math.min(rules.maxPicks - staying.length, rules.maxNewPer30Days - recent);

  const taken: Array<{ sector: string; industry: string }> = [...staying];
  const known = new Set(paper.picks.filter((p) => p.exit === null || now - p.exit.time < YEAR).map((p) => p.symbol));
  const buys: GoldBuy[] = [];
  for (const { facts, score } of candidates) {
    if (buys.length >= room) break;
    // Held already, or given up on within the last year.
    if (known.has(facts.symbol)) continue;
    const sector = facts.sector as string;
    const industry = facts.industry as string;
    if (taken.filter((x) => x.industry === industry).length >= rules.maxPerIndustry || taken.filter((x) => x.sector === sector).length >= rules.maxPerSector) continue;
    taken.push({ sector, industry });
    buys.push({ side: "buy", symbol: facts.symbol, providerSymbol: facts.providerSymbol, placedAt: now, name: facts.name, sector, industry, score, stake: rules.budget / rules.maxPicks });
  }
  return { ...paper, orders: [...sells, ...buys] };
}

// --------------------------------------------------------------------------
// Report
// --------------------------------------------------------------------------

export interface PickResult extends GoldPick {
  /** Worth now, or what the sale brought. */
  value: number;
  indexValue: number;
  returnPct: number;
  indexReturnPct: number;
}

export interface GoldSum {
  invested: number;
  value: number;
  /** The same money in the S&P 500 fund. */
  indexValue: number;
  returnPct: number;
  indexReturnPct: number;
}

export interface GoldReport {
  startedAt: number;
  open: PickResult[];
  sold: PickResult[];
  orders: Array<GoldBuy | GoldSell>;
  /** Null before the first purchase. */
  total: GoldSum | null;
  /** The same without the best pick, to show how much hangs on one company; null under two picks. */
  withoutBest: GoldSum | null;
  best: string | null;
  doubled: number;
  halved: number;
  beatIndex: number;
  /** Picks that were sold or held for a year, and how many are needed for a verdict. */
  seasoned: number;
  needed: number;
}

function sumOf(results: readonly PickResult[]): GoldSum {
  const invested = results.reduce((acc, p) => acc + p.stake, 0);
  const value = results.reduce((acc, p) => acc + p.value, 0);
  const indexValue = results.reduce((acc, p) => acc + p.indexValue, 0);
  return { invested, value, indexValue, returnPct: (value / invested - 1) * 100, indexReturnPct: (indexValue / invested - 1) * 100 };
}

export function goldReport(paper: GoldPaper, rules: GoldConfig): GoldReport {
  const all = paper.picks
    .map((p): PickResult => {
      const value = p.exit?.value ?? p.shares * p.close;
      const indexValue = p.exit?.indexValue ?? p.indexShares * p.indexClose;
      return { ...p, value, indexValue, returnPct: (value / p.stake - 1) * 100, indexReturnPct: (indexValue / p.stake - 1) * 100 };
    })
    .sort((a, b) => b.returnPct - a.returnPct);
  const best = all[0];
  return {
    startedAt: paper.startedAt,
    open: all.filter((p) => p.exit === null),
    sold: all.filter((p) => p.exit !== null),
    orders: paper.orders,
    total: all.length === 0 ? null : sumOf(all),
    withoutBest: all.length < 2 ? null : sumOf(all.slice(1)),
    best: best?.symbol ?? null,
    doubled: all.filter((p) => p.returnPct >= 100).length,
    halved: all.filter((p) => p.returnPct <= -50).length,
    beatIndex: all.filter((p) => p.value > p.indexValue).length,
    seasoned: all.filter((p) => p.exit !== null || p.closeTime - p.entryTime >= YEAR).length,
    needed: rules.judgeAfterPicks,
  };
}
