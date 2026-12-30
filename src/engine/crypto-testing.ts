/** Candles for the crypto tests. */

import { type CoinBar, CoinHistory, DAY_MS } from "../core/coin-history.ts";
import type { Market } from "./crypto-strategies.ts";

/** Day 0 of the test candles, a day number. */
export const DAY0 = 20_000;

/** One candle per close, starting at DAY0 + `offset`. Extra fields per candle through `shape`. */
export function coinOf(symbol: string, closes: readonly number[], shape: (i: number) => Partial<CoinBar> = () => ({}), offset = 0): CoinHistory {
  return new CoinHistory(
    symbol,
    closes.map((close, i) => ({ time: (DAY0 + offset + i) * DAY_MS, open: closes[i - 1] ?? close, high: close, low: close, close, volume: 100, dollars: 100 * close, ...shape(i) })),
  );
}

export const marketOf = (bitcoin: CoinHistory, coins: CoinHistory[] = [], eligible: Market["eligible"] = () => true): Market => ({ bitcoin, coins, eligible });
export const flat = (n: number, value = 100): number[] => new Array<number>(n).fill(value);
export const steps = (n: number, from: number, step: number): number[] => Array.from({ length: n }, (_, i) => from + step * i);
/** A repeatable, wandering price path. */
export function wander(n: number, seed: number, drift = 0): number[] {
  let x = 100;
  let s = seed;
  return Array.from({ length: n }, () => {
    s = (s * 1_103_515_245 + 12_345) % 2_147_483_648;
    x *= 1 + drift + (s / 2_147_483_648 - 0.5) * 0.08;
    return x;
  });
}
