/**
 * The daily coin scanner: a score from 0 to 100 for every coin that passes the filters.
 *
 * It shows what is moving. It is not a buy signal: over 2022-2026 the coins with the
 * highest scores did worst in the week that followed, so nothing here feeds a strategy.
 */

import type { CryptoConfig } from "../config.ts";
import type { CoinHistory } from "../core/coin-history.ts";
import { percentiles, strengthOverBitcoin, strongerThanBitcoin } from "./crypto-strategies.ts";

export interface ScannerRow {
  symbol: string;
  score: number;
  /** Each part from 0 to 100, before weighting. */
  parts: { strength: number; momentum: number; trend: number; volume: number; breakout: number };
  close: number;
  /** Price change in percent. */
  week: number;
  month: number;
  quarter: number;
  /** Percentage points ahead of Bitcoin over 30 days. */
  aheadOfBtc: number;
  rsi: number;
  /** The day's volume against the 20 days before; 1 is normal. */
  volumeRatio: number;
  /** Typical daily move over 30 days, in percent. */
  dailyMovePct: number;
  strongerThanBtc: boolean | null;
}

/** Four yes/no facts, 25 points each: short above middle, middle above long, and the price above both ends. */
function trendPoints(close: number, e20: number, e50: number, e200: number): number {
  return [close > e20, e20 > e50, e50 > e200, close > e200].filter(Boolean).length * 25;
}

export function scanCoins(coins: readonly CoinHistory[], bitcoin: CoinHistory, day: number, weights: CryptoConfig["weights"]): ScannerRow[] {
  const facts = coins.flatMap((coin) => {
    const i = coin.at(day);
    if (i < 0) return [];
    const at = (series: readonly (number | null)[]): number | null => series[i] ?? null;
    const close = coin.closes[i] as number;
    const known = {
      week: at(coin.change(7)),
      month: at(coin.change(30)),
      quarter: at(coin.change(90)),
      s30: strengthOverBitcoin(coin, bitcoin, day, 30),
      s90: strengthOverBitcoin(coin, bitcoin, day, 90),
      e20: at(coin.ema(20)),
      e50: at(coin.ema(50)),
      e200: at(coin.ema(200)),
      rsi: at(coin.rsi(14)),
      ratio: at(coin.volumeRatio(20)),
      growth: at(coin.volumeTrend()),
      high: at(coin.priorHigh(20)),
    };
    if (Object.values(known).some((v) => v === null)) return [];
    const k = known as Record<keyof typeof known, number>;
    let moves = 0;
    for (let j = i - 29; j <= i; j++) moves += Math.abs((coin.closes[j] as number) / (coin.closes[j - 1] as number) - 1);
    return [{ coin, close, dailyMove: moves / 30, ...k }];
  });
  const place = (value: (f: (typeof facts)[number]) => number): number[] => percentiles(facts.map(value));
  const strength = place((f) => (f.s30 + f.s90) / 2);
  const [week, month, quarter] = [place((f) => f.week), place((f) => f.month), place((f) => f.quarter)];
  const [ratio, growth] = [place((f) => f.ratio), place((f) => f.growth)];
  const breakout = place((f) => f.close / f.high);
  return facts
    .map((f, i): ScannerRow => {
      const parts = {
        strength: strength[i] as number,
        momentum: ((week[i] as number) + (month[i] as number) + (quarter[i] as number)) / 3,
        trend: trendPoints(f.close, f.e20, f.e50, f.e200),
        volume: ((ratio[i] as number) + (growth[i] as number)) / 2,
        breakout: breakout[i] as number,
      };
      return {
        symbol: f.coin.symbol,
        score: (Object.keys(parts) as (keyof typeof parts)[]).reduce((sum, key) => sum + weights[key] * parts[key], 0),
        parts,
        close: f.close,
        week: f.week * 100,
        month: f.month * 100,
        quarter: f.quarter * 100,
        aheadOfBtc: f.s30 * 100,
        rsi: f.rsi,
        volumeRatio: f.ratio,
        dailyMovePct: f.dailyMove * 100,
        strongerThanBtc: strongerThanBitcoin(f.coin, bitcoin, day),
      };
    })
    .sort((a, b) => b.score - a.score);
}
