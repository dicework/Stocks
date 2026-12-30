/**
 * What is on the lists right now, for the search field: read from the saved scans of all
 * four Stocks tabs and of the Crypto side. It reads only; nothing here scans or saves.
 */

import { loadPortfolio } from "./app.ts";
import { loadCryptoScan } from "./app-crypto.ts";
import { loadGoldScan } from "./app-gold.ts";
import { trendCompanies } from "./app-trends.ts";
import type { AppConfig, Strategy } from "./config.ts";
import type { CompanyFacts, Fundamentals } from "./data/types.ts";
import { listedCoins, type ListedCoin, type ListedStock, type ListRow, mergeRows } from "./engine/search.ts";
import type { ScanResult } from "./pipeline/scan.ts";

const about = (f: Pick<Fundamentals | CompanyFacts, "symbol" | "name" | "marketCap">): Pick<ListRow, "symbol" | "name" | "marketCap"> => ({ symbol: f.symbol, name: f.name, marketCap: f.marketCap });

/**
 * `scans` are the latest ones the page can show. `inMt5` are the stocks in the connected
 * MetaTrader 5 account, or null while that link is off; the Momentum tab then shows the
 * positions recorded by hand. The paper records are left out: they are simulations.
 */
export function stocksOnLists(config: AppConfig, scans: Record<Strategy, ScanResult | null>, inMt5: readonly string[] | null, now: number = Date.now()): ListedStock[] {
  const list = (tab: Strategy): ListRow[] => (scans[tab]?.candidates ?? []).map((c) => ({ tab, status: c.decision.status, ...about(c.fundamentals) }));
  const mine = (tab: Strategy, symbols: readonly string[]): ListRow[] => symbols.map((symbol) => ({ tab, status: "mine", symbol, name: null, marketCap: null }));
  const recorded = (tab: Strategy): string[] => loadPortfolio(config, tab).positions.filter((p) => p.status === "open").map((p) => p.symbol);
  return mergeRows([
    ...trendCompanies(config, now).map((c): ListRow => ({ tab: "trends", status: c.label, ...about(c.facts) })),
    ...list("momentum"),
    ...mine("momentum", inMt5 ?? recorded("momentum")),
    ...list("dip"),
    ...mine("dip", recorded("dip")),
    ...(loadGoldScan()?.candidates ?? []).map((c): ListRow => ({ tab: "gold", status: "passes", ...about(c.facts) })),
  ]);
}

/** Empty before the first crypto scan: no coin could be opened then, Bitcoin included. */
export function coinsOnList(): ListedCoin[] {
  const scan = loadCryptoScan();
  return scan === null ? [] : listedCoins(scan.coins);
}
