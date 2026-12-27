/**
 * The Trends tab's paper record: does following its labels beat simply holding the
 * S&P 500 or the Nasdaq-100?
 *
 * It buys what is labelled Buy and sells what an exit rule says to sell, with
 * simulated money from the day of the first scan, and marks itself to every session's
 * close next to both indexes. Nothing here is ever counted as something the owner owns.
 *
 * Everything unclear is settled against the record: an order fills at the first open
 * AFTER it was placed (never at a price already past when the label was worked out), a
 * gap through the stop sells at the open, and slippage and commission are always paid.
 *
 * Separately, every label is followed for 1, 3 and 6 months against both indexes,
 * bought or not: that shows whether Buy really does better than Wait and Pass.
 */

import type { AppConfig } from "../config.ts";
import { commission, financingCost, nightsHeld, simulateEntry, simulateExit } from "../core/fills.ts";
import type { Bar } from "../core/indicators.ts";
import { mean } from "../core/math.ts";
import { maxDrawdown, MIN_TRADES_FOR_INFERENCE } from "../core/metrics.ts";
import type { ThemeId } from "../engine/themes.ts";
import { type Histories, trendPlan, type TrendScan, type TrendView } from "../pipeline/trends.ts";

interface PaperOrder {
  symbol: string;
  providerSymbol: string;
  placedAt: number;
}

export interface BuyOrder extends PaperOrder {
  side: "buy";
  theme: ThemeId | null;
  shares: number;
  maxEntry: number;
  stop: number;
  score: number;
  /** Whether a Claude review that counted was part of the score. */
  reviewed: boolean;
}

export interface SellOrder extends PaperOrder {
  side: "sell";
  reason: string;
}

export interface PaperHolding {
  symbol: string;
  providerSymbol: string;
  theme: ThemeId | null;
  shares: number;
  entryPrice: number;
  entryTime: number;
  stop: number;
  score: number;
  reviewed: boolean;
  /** The last session's close it was valued at. */
  close: number;
}

export interface PaperTrade {
  symbol: string;
  theme: ThemeId | null;
  shares: number;
  entryPrice: number;
  entryTime: number;
  exitPrice: number;
  exitTime: number;
  score: number;
  reviewed: boolean;
  /** After slippage, commission and any financing. */
  pnl: number;
  returnPct: number;
  reason: string;
}

export interface CurvePoint {
  time: number;
  equity: number;
  /** Closes of the S&P 500 and Nasdaq-100 funds. */
  market: number;
  growth: number;
}

/** Sessions after which a label is judged: about one, three and six months. */
export const FOLLOW_SESSIONS = [21, 63, 126] as const;
export type FollowedLabel = "buy" | "wait" | "pass";

export interface LabelObservation {
  symbol: string;
  providerSymbol: string;
  label: FollowedLabel;
  score: number;
  observedAt: number;
  /** Return minus the S&P 500's and the Nasdaq-100's, in points, per horizon; null until it has passed. */
  vsMarket: Array<number | null>;
  vsGrowth: Array<number | null>;
}

export interface TrendPaper {
  version: 1;
  startingEquity: number;
  startedAt: number;
  cash: number;
  orders: Array<BuyOrder | SellOrder>;
  holdings: PaperHolding[];
  trades: PaperTrade[];
  /** One point per session, the first being the session before the start. */
  curve: CurvePoint[];
  observations: LabelObservation[];
}

export interface Indexes {
  market: readonly Bar[];
  growth: readonly Bar[];
}

const last = <T>(xs: readonly T[]): T | undefined => xs[xs.length - 1];

export function startPaper(equity: number, indexes: Indexes, now: number): TrendPaper {
  const market = last(indexes.market);
  const growth = indexes.growth.find((b) => b.time === market?.time);
  if (market === undefined || growth === undefined) throw new Error("the paper record cannot start without a price for both indexes");
  return {
    version: 1,
    startingEquity: equity,
    startedAt: now,
    cash: equity,
    orders: [],
    holdings: [],
    trades: [],
    curve: [{ time: market.time, equity, market: market.close, growth: growth.close }],
    observations: [],
  };
}

/** Until its first purchase the record takes over a changed account size; after that a change would falsify its results. */
export function fitPaper(paper: TrendPaper, equity: number): TrendPaper {
  if (paper.startingEquity === equity || paper.holdings.length > 0 || paper.trades.length > 0) return paper;
  return { ...paper, startingEquity: equity, cash: equity, curve: paper.curve.map((p) => ({ ...p, equity })) };
}

/** Differences smaller than this between a stored close and the same close in today's history are rounding, not a split. */
const SPLIT_TOLERANCE = 0.02;

/** What a split since `time` multiplied the whole price history by; 1 when there was none. */
export function splitRatio(bars: readonly Bar[], time: number, storedClose: number): number {
  const same = bars.find((b) => b.time === time);
  if (same === undefined || Math.abs(same.close / storedClose - 1) <= SPLIT_TOLERANCE) return 1;
  return same.close / storedClose;
}

/** Splits rewrite a stock's whole price history; the holding is rewritten the same way, leaving its value unchanged. */
function adjustForSplit(h: PaperHolding, bars: readonly Bar[], time: number): PaperHolding {
  const ratio = splitRatio(bars, time, h.close);
  return ratio === 1 ? h : { ...h, shares: h.shares / ratio, entryPrice: h.entryPrice * ratio, stop: h.stop * ratio, close: h.close * ratio };
}

/** Rescales one index's stored closes when its fund split. */
function adjustCurve(curve: readonly CurvePoint[], bars: readonly Bar[], key: "market" | "growth"): CurvePoint[] {
  const point = last(curve) as CurvePoint;
  const ratio = splitRatio(bars, point.time, point[key]);
  return ratio === 1 ? [...curve] : curve.map((p) => ({ ...p, [key]: p[key] * ratio }));
}

/** Moves the record forward through every completed session since it was last updated. */
export function advancePaper(paper: TrendPaper, histories: Histories, indexes: Indexes, config: AppConfig): TrendPaper {
  const { costs } = config;
  const slip = costs.slippagePct / 100;
  const from = (last(paper.curve) as CurvePoint).time;
  const curve = adjustCurve(adjustCurve(paper.curve, indexes.market, "market"), indexes.growth, "growth");
  const growthAt = new Map(indexes.growth.map((b) => [b.time, b.close]));
  const barsOf = new Map([...histories].map(([symbol, bars]) => [symbol, new Map(bars.map((b) => [b.time, b]))]));
  const trades = [...paper.trades];
  let cash = paper.cash;
  let orders = [...paper.orders];
  let holdings = paper.holdings.map((h) => adjustForSplit(h, histories.get(h.providerSymbol) ?? [], from));

  const close = (h: PaperHolding, price: number, time: number, reason: string): void => {
    const fill = price * (1 - slip);
    const fees = commission(h.shares, costs) + financingCost(h.shares * h.entryPrice, nightsHeld(h.entryTime, time), costs);
    cash += h.shares * fill - fees;
    // The commission of the purchase left the account at the purchase; the trade's own result includes both.
    const pnl = h.shares * (fill - h.entryPrice) - fees - commission(h.shares, costs);
    const { symbol, theme, shares, entryPrice, entryTime, score, reviewed } = h;
    trades.push({ symbol, theme, shares, entryPrice, entryTime, exitPrice: fill, exitTime: time, score, reviewed, pnl, returnPct: (pnl / (shares * entryPrice)) * 100, reason });
  };

  for (const session of indexes.market) {
    if (session.time <= from) continue;
    const { time } = session;
    const bar = (providerSymbol: string): Bar | undefined => barsOf.get(providerSymbol)?.get(time);
    const due = orders.filter((o) => o.placedAt < time);
    orders = orders.filter((o) => o.placedAt >= time);

    // Sales first: they free the cash the purchases may need.
    const selling = new Map(due.flatMap((o) => (o.side === "sell" ? [[o.symbol, o] as const] : [])));
    holdings = holdings.filter((h) => {
      const order = selling.get(h.symbol);
      if (order === undefined) return true;
      const today = bar(h.providerSymbol);
      if (today === undefined) {
        // It did not trade today: try again at the next open.
        orders.push(order);
        return true;
      }
      close(h, today.open, time, order.reason);
      return false;
    });
    const bought = new Set<string>();
    for (const o of due) {
      const today = bar(o.providerSymbol);
      if (o.side !== "buy" || today === undefined || holdings.some((h) => h.symbol === o.symbol)) continue;
      if (!simulateEntry(today, { stop: o.stop, target: Number.POSITIVE_INFINITY, maxEntry: o.maxEntry }).filled) continue;
      const entryPrice = today.open * (1 + slip);
      const spend = o.shares * entryPrice + commission(o.shares, costs);
      if (spend > cash) continue;
      cash -= spend;
      bought.add(o.symbol);
      holdings.push({ symbol: o.symbol, providerSymbol: o.providerSymbol, theme: o.theme, shares: o.shares, entryPrice, entryTime: time, stop: o.stop, score: o.score, reviewed: o.reviewed, close: today.close });
    }
    holdings = holdings.flatMap((h) => {
      const today = bar(h.providerSymbol);
      if (today === undefined) return [h];
      const exit = simulateExit(today, h.stop, Number.POSITIVE_INFINITY, bought.has(h.symbol));
      if (exit !== null) {
        close(h, exit.price, time, exit.reason === "gap-stop" ? "Opened below its stop" : "Reached its stop");
        return [];
      }
      return [{ ...h, close: today.close }];
    });

    const growth = growthAt.get(time) ?? (last(curve) as CurvePoint).growth;
    curve.push({ time, equity: holdings.reduce((acc, h) => acc + h.shares * h.close, cash), market: session.close, growth });
  }
  return { ...paper, cash, orders, holdings, trades, curve, observations: paper.observations.map((o) => fillObservation(o, histories, indexes)) };
}

/** Replaces the waiting orders with what the labels say now, best score first, inside the account's limits. */
export function placeOrders(paper: TrendPaper, view: TrendView, scan: TrendScan, config: AppConfig, now: number): TrendPaper {
  const t = config.trends;
  const bySymbol = new Map(view.companies.map((c) => [c.symbol, c] as const));
  const sells = paper.holdings.flatMap((h): SellOrder[] => {
    const reason = bySymbol.get(h.symbol)?.signal.exits[0];
    return reason === undefined ? [] : [{ side: "sell", symbol: h.symbol, providerSymbol: h.providerSymbol, placedAt: now, reason }];
  });
  const leaving = new Set(sells.map((s) => s.symbol));
  const staying = paper.holdings.filter((h) => !leaving.has(h.symbol));
  const equity = (last(paper.curve) as CurvePoint).equity;
  const themeCount = new Map<ThemeId | null, number>();
  for (const h of staying) themeCount.set(h.theme, (themeCount.get(h.theme) ?? 0) + 1);
  let count = staying.length;
  let cashLeft = Math.max(0, paper.cash);
  let risk = staying.reduce((acc, h) => acc + h.shares * Math.max(0, h.entryPrice - h.stop), 0);
  const defensive = scan.market.regime === "defensive" ? config.regime.defensiveRiskMultiplier : 1;

  const buys: BuyOrder[] = [];
  const held = new Set(paper.holdings.map((h) => h.symbol));
  for (const c of [...view.companies].sort((a, b) => b.score.total - a.score.total)) {
    if (!c.signal.buy || c.price === null || held.has(c.symbol)) continue;
    if (count >= t.maxOpenPositions || (themeCount.get(c.theme) ?? 0) >= t.maxPerTheme || equity <= 0) continue;
    const plan = trendPlan(c.price, { equity, currentHeatPct: (risk / equity) * 100, cashLeft }, defensive, t);
    if (plan === null || plan.shares === 0) continue;
    buys.push({
      side: "buy",
      symbol: c.symbol,
      providerSymbol: c.facts.providerSymbol,
      theme: c.theme,
      placedAt: now,
      shares: plan.shares,
      maxEntry: plan.maxEntry,
      stop: plan.stop,
      score: c.score.total,
      reviewed: c.reviewCounts,
    });
    count++;
    themeCount.set(c.theme, (themeCount.get(c.theme) ?? 0) + 1);
    cashLeft -= plan.positionValue;
    risk += plan.riskAmount;
  }
  return { ...paper, orders: [...sells, ...buys] };
}

// --------------------------------------------------------------------------
// Label follow-up
// --------------------------------------------------------------------------

const DAY = 86_400_000;
/** The same label on the same company is followed again only after this long, so its results do not overlap much. */
const REPEAT_AFTER_DAYS = 91;

/** Starts following each company's label, unless the same one is already being followed. */
export function observeLabels(paper: TrendPaper, view: TrendView, now: number): TrendPaper {
  // Per company and label, so one that keeps switching between two labels is not counted over and over.
  const key = (symbol: string, label: FollowedLabel): string => `${symbol} ${label}`;
  const newest = new Map(paper.observations.map((o) => [key(o.symbol, o.label), o.observedAt] as const));
  const none = (): null[] => FOLLOW_SESSIONS.map(() => null);
  const fresh = view.companies.flatMap((c): LabelObservation[] => {
    // What the label would be for someone who does not hold it, so an owned company is judged like the others.
    const label: FollowedLabel | null = c.price === null ? null : c.signal.buy ? "buy" : c.label === "pass" || c.label === "wait" ? c.label : null;
    if (label === null || now - (newest.get(key(c.symbol, label)) ?? 0) < REPEAT_AFTER_DAYS * DAY) return [];
    return [{ symbol: c.symbol, providerSymbol: c.facts.providerSymbol, label, score: c.score.total, observedAt: now, vsMarket: none(), vsGrowth: none() }];
  });
  return { ...paper, observations: [...paper.observations, ...fresh] };
}

/** Fills the results whose time has come, measured from the first close after the label was seen. */
function fillObservation(o: LabelObservation, histories: Histories, indexes: Indexes): LabelObservation {
  if (!o.vsMarket.includes(null)) return o;
  const bars = histories.get(o.providerSymbol) ?? [];
  // Without a bar from before the label, the history does not reach back far enough to know which close came first.
  if (bars.length === 0 || (bars[0] as Bar).time > o.observedAt) return o;
  const start = bars.findIndex((b) => b.time > o.observedAt);
  const base = bars[start];
  if (start < 0 || base === undefined) return o;
  const against = (index: readonly Bar[], end: Bar): number | null => {
    const a = index.find((b) => b.time === base.time);
    const b = index.find((x) => x.time === end.time);
    return a === undefined || b === undefined ? null : (end.close / base.close - b.close / a.close) * 100;
  };
  const fill = (known: ReadonlyArray<number | null>, index: readonly Bar[]): Array<number | null> =>
    FOLLOW_SESSIONS.map((sessions, i) => {
      const end = bars[start + sessions];
      return known[i] ?? (end === undefined ? null : against(index, end));
    });
  return { ...o, vsMarket: fill(o.vsMarket, indexes.market), vsGrowth: fill(o.vsGrowth, indexes.growth) };
}

// --------------------------------------------------------------------------
// Report
// --------------------------------------------------------------------------

export interface YardstickResult {
  returnPct: number;
  /** The biggest fall from a high, in percent; positive. */
  drawdownPct: number;
}

export interface TrendPaperReport {
  startedAt: number;
  sessions: number;
  equity: number;
  startingEquity: number;
  paper: YardstickResult;
  market: YardstickResult;
  growth: YardstickResult;
  holdings: PaperHolding[];
  orders: Array<BuyOrder | SellOrder>;
  trades: PaperTrade[];
  winRatePct: number | null;
  /** Finished trades needed before the record says anything. */
  tradesNeeded: number;
  curve: CurvePoint[];
  labels: Array<{ label: FollowedLabel; followed: number; results: Array<{ sessions: number; finished: number; vsMarket: number | null; vsGrowth: number | null }> }>;
}

function yardstick(curve: readonly CurvePoint[], pick: (p: CurvePoint) => number): YardstickResult {
  const first = curve[0];
  const end = last(curve);
  if (first === undefined || end === undefined) return { returnPct: 0, drawdownPct: 0 };
  return {
    returnPct: (pick(end) / pick(first) - 1) * 100,
    drawdownPct: Math.abs(maxDrawdown(curve.map((p) => ({ time: p.time, equity: pick(p) }))).maxDrawdown) * 100,
  };
}

export function paperReport(paper: TrendPaper): TrendPaperReport {
  const average = (xs: ReadonlyArray<number | null | undefined>): number | null => {
    const known = xs.filter((x): x is number => x !== null && x !== undefined);
    return known.length === 0 ? null : mean(known);
  };
  return {
    startedAt: paper.startedAt,
    sessions: paper.curve.length - 1,
    equity: last(paper.curve)?.equity ?? paper.startingEquity,
    startingEquity: paper.startingEquity,
    paper: yardstick(paper.curve, (p) => p.equity),
    market: yardstick(paper.curve, (p) => p.market),
    growth: yardstick(paper.curve, (p) => p.growth),
    holdings: paper.holdings,
    orders: paper.orders,
    trades: [...paper.trades].sort((a, b) => b.exitTime - a.exitTime),
    winRatePct: paper.trades.length === 0 ? null : (paper.trades.filter((t) => t.pnl > 0).length / paper.trades.length) * 100,
    tradesNeeded: MIN_TRADES_FOR_INFERENCE,
    curve: paper.curve,
    labels: (["buy", "wait", "pass"] as const).map((label) => {
      const seen = paper.observations.filter((o) => o.label === label);
      return {
        label,
        followed: seen.length,
        results: FOLLOW_SESSIONS.map((sessions, i) => ({
          sessions,
          finished: seen.filter((o) => (o.vsMarket[i] ?? null) !== null).length,
          vsMarket: average(seen.map((o) => o.vsMarket[i])),
          vsGrowth: average(seen.map((o) => o.vsGrowth[i])),
        })),
      };
    }),
  };
}
