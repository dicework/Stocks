/**
 * Two coins against each other: how many of the second one of the first buys, day by day.
 *
 * It answers "is this a good day to switch from one to the other, compared with other
 * days?" and nothing more. It is not a signal and no strategy reads it. Only closes that
 * both coins have are used, and none after the day asked for.
 */

import { type CoinHistory } from "../core/coin-history.ts";

/** How far back the table looks, in days. */
export const LOOK_BACKS = [1, 7, 30, 90, 365] as const;
/** The periods today is placed in, in days; the whole shared history is added to these. */
const PERIODS = [90, 365] as const;
/** With fewer days than this, "more than usual" would mean nothing. */
const FEWEST_DAYS = 30;

export interface PairPoint {
  day: number;
  /** How many of the second coin one of the first bought at the close. */
  ratio: number;
}

export interface PairChange {
  days: number;
  day: number;
  ratio: number;
  /** Each coin's own change in dollars since then, in percent. */
  firstPct: number;
  secondPct: number;
  /** What is left of one first coin after switching to the second then and back at the last close, both switches paid for. */
  back: number;
}

export interface PairPeriod {
  /** Days, or "all" for the whole history the two share. */
  key: number | "all";
  from: number;
  low: PairPoint;
  high: PairPoint;
  /** Half of the days were above it and half below. */
  usual: number;
  /** On how many of the days before the last one the ratio was lower, in percent. */
  abovePct: number;
  /** Where the last close stands: the first coin buys unusually many of the second, unusually few, or neither. */
  level: "many" | "few" | "normal";
}

export interface CoinPair {
  day: number;
  ratio: number;
  points: PairPoint[];
  changes: PairChange[];
  periods: PairPeriod[];
}

export interface PairOptions {
  /** Fee and slippage for one trade of each coin, in percent. */
  firstCostPct: number;
  secondCostPct: number;
  /** The last close is unusual when it is among this many percent of the highest or lowest days. */
  unusualPct: number;
}

function pointsOf(first: CoinHistory, second: CoinHistory, day: number): PairPoint[] {
  const out: PairPoint[] = [];
  for (let i = 0; i < first.closes.length; i++) {
    const on = first.dayAt(i);
    if (on > day) break;
    const j = second.at(on);
    if (j >= 0) out.push({ day: on, ratio: (first.closes[i] as number) / (second.closes[j] as number) });
  }
  return out;
}

/**
 * The middle day's ratio. An average would call a coin dearer than usual in one direction
 * without calling the other cheaper; this gives the same answer with the coins swapped.
 */
function middle(ratios: readonly number[]): number {
  const s = [...ratios].sort((a, b) => a - b);
  const half = s.length >> 1;
  return s.length % 2 === 1 ? (s[half] as number) : Math.sqrt((s[half - 1] as number) * (s[half] as number));
}

function periodOf(key: PairPeriod["key"], points: readonly PairPoint[], unusualPct: number): PairPeriod {
  const now = points[points.length - 1] as PairPoint;
  const before = points.slice(0, -1);
  const share = (n: number): number => (n / before.length) * 100;
  const abovePct = share(before.filter((p) => p.ratio < now.ratio).length);
  const belowPct = share(before.filter((p) => p.ratio > now.ratio).length);
  return {
    key,
    from: (points[0] as PairPoint).day,
    low: points.reduce((a, b) => (b.ratio < a.ratio ? b : a)),
    high: points.reduce((a, b) => (b.ratio > a.ratio ? b : a)),
    usual: middle(points.map((p) => p.ratio)),
    abovePct,
    level: abovePct >= 100 - unusualPct ? "many" : belowPct >= 100 - unusualPct ? "few" : "normal",
  };
}

/** Null when either coin has no close on `day`: the answer would be about another day. */
export function compareCoins(first: CoinHistory, second: CoinHistory, day: number, options: PairOptions): CoinPair | null {
  const [a, b] = [first.at(day), second.at(day)];
  if (a < 0 || b < 0) return null;
  const points = pointsOf(first, second, day);
  const ratio = (points[points.length - 1] as PairPoint).ratio;
  // A switch sells one coin and buys the other, so it pays both costs; there and back is two switches.
  const kept = ((1 - options.firstCostPct / 100) * (1 - options.secondCostPct / 100)) ** 2;
  const changes = LOOK_BACKS.flatMap((days): PairChange[] => {
    const [i, j] = [first.at(day - days), second.at(day - days)];
    if (i < 0 || j < 0) return [];
    const [firstThen, secondThen] = [first.closes[i] as number, second.closes[j] as number];
    const then = firstThen / secondThen;
    return [
      {
        days,
        day: day - days,
        ratio: then,
        firstPct: ((first.closes[a] as number) / firstThen - 1) * 100,
        secondPct: ((second.closes[b] as number) / secondThen - 1) * 100,
        back: (then / ratio) * kept,
      },
    ];
  });
  const start = (points[0] as PairPoint).day;
  const periods = PERIODS.filter((days) => start <= day - days).map((days) => periodOf(days, points.filter((p) => p.day >= day - days), options.unusualPct));
  if (points.length > FEWEST_DAYS && !periods.some((p) => p.from === start)) periods.push(periodOf("all", points, options.unusualPct));
  return { day, ratio, points, changes, periods };
}
