/**
 * npm run world: measures every world rule again on up to 22 years of real prices,
 * dividends included, and says where the figures in src/engine/world-rules.ts differ.
 * To try a new rule, add it there and run this before trusting it.
 */

import { TradingViewProvider } from "../data/tradingview.ts";
import type { ClosePoint } from "../data/types.ts";
import { type Direction, driverOf, measureRule, monthEnds, WORLD_RULES } from "../engine/world-rules.ts";
import { newYorkDate } from "../pipeline/scan.ts";
import { loadConfig } from "../settings.ts";

const BARS = 5600;
const config = loadConfig();
const { world } = config.trends;
const market = config.technical.benchmark;
const provider = new TradingViewProvider({ concurrency: 8, historyTimeoutMs: 30_000 });

try {
  const today = newYorkDate(Date.now());
  const prices = new Map<string, readonly ClosePoint[]>();
  const drivers = new Set(WORLD_RULES.map((r) => driverOf(r.driver).symbol));
  await Promise.all([...new Set([market, ...drivers, ...WORLD_RULES.map((r) => r.fund)])].map(async (s) => prices.set(s, await provider.closes(s, BARS, drivers.has(s) ? "splits" : "dividends"))));
  const months = (symbol: string): Map<string, number> => monthEnds(prices.get(symbol) as readonly ClosePoint[], today);
  for (const rule of WORLD_RULES) {
    const driver = driverOf(rule.driver);
    const limit = driver.unit === "points" ? world.bigRatePoints : driver.id === "dollar" ? world.bigDollarPct : world.bigMovePct;
    const fund = months(rule.fund);
    const now = measureRule(rule, driver.unit, limit, { driver: months(driver.symbol), fund, market: months(market) });
    const show = (d: Direction): string => `${d} ${now[d].pct}% of ${now[d].months} (saved: ${rule.held[d].pct}% of ${rule.held[d].months})${Math.abs(now[d].pct - rule.held[d].pct) > 3 ? " DIFFERS" : ""}`;
    console.log(`${driver.name}, ${rule.group}, since ${[...fund.keys()][0]}: ${show("up")}; ${show("down")}`);
  }
} finally {
  await provider.close();
}
