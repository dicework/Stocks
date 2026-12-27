/** Made-up companies and prices for the Trends tests. */

import type { Bar } from "../core/indicators.ts";
import type { CompanyFacts } from "../data/types.ts";
import type { PriceFacts } from "./company-score.ts";

const DAY = 86_400_000;
/** 2026-06-01, 14:30 UTC: a New York market open. */
export const SESSION_ZERO = Date.UTC(2026, 5, 1, 14, 30);

/** One bar a calendar day; each bar opens at its close and moves 1% either way, unless told otherwise. */
export function daily(closes: readonly number[], start: number = SESSION_ZERO, bar: Partial<Record<number, Partial<Bar>>> = {}): Bar[] {
  return closes.map((close, i) => ({ time: start + i * DAY, open: close, high: close * 1.01, low: close * 0.99, close, volume: 1_000_000, ...bar[i] }));
}

/** A healthy, growing company: it earns every point figures alone can give, except for strength. */
export function facts(over: Partial<CompanyFacts> = {}): CompanyFacts {
  const symbol = over.symbol ?? "GROW";
  return {
    symbol,
    providerSymbol: `NASDAQ:${symbol}`,
    name: "Grow Inc.",
    sector: "Technology Services",
    industry: "Packaged Software",
    price: 110,
    marketCap: 1_100_000_000,
    enterpriseValue: 1_000_000_000,
    revenueTtm: 400_000_000,
    salesGrowthQuarterPct: 60,
    salesGrowthPriorQuarterPct: 40,
    salesGrowthTtmPct: 50,
    grossMarginPct: 60,
    operatingMarginPct: 25,
    cash: 200_000_000,
    netDebt: -100_000_000,
    freeCashFlowTtm: 50_000_000,
    shareCountGrowthPct: 0,
    earningsDate: SESSION_ZERO + 40 * DAY,
    lastEarningsDate: SESSION_ZERO - 50 * DAY,
    listedDate: Date.UTC(2015, 0, 1),
    asOf: SESSION_ZERO,
    ...over,
  };
}

/** A stock 10% above its 200-day average, 30 points ahead of the market. */
export function price(over: Partial<PriceFacts> = {}): PriceFacts {
  return {
    time: SESSION_ZERO,
    close: 110,
    bars: 400,
    sma50: 105,
    sma200: 100,
    aboveSma200Pct: 10,
    atr: 2,
    avgDollarVolume: 100_000_000,
    fromHighPct: -5,
    excessLongPct: 30,
    excessShortPct: 10,
    ...over,
  };
}
