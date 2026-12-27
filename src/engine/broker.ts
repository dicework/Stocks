/**
 * Which of the connected broker's symbols trades a given stock.
 *
 * Matched by ISIN, so a broker that calls NVIDIA "NVIDIA" and another that calls
 * it "NVDA.US" both work. A name is used only when one side has no ISIN, and
 * never when two ISINs disagree: same name, different ISIN, different company.
 */

import type { BrokerSymbol, BrokerSymbols } from "../data/mt5.ts";

export interface BrokerIndex {
  server: string;
  company: string;
  byIsin: Map<string, BrokerSymbol>;
  byTicker: Map<string, BrokerSymbol>;
  /** Exact broker names of every share it offers. */
  names: Set<string>;
}

/**
 * A broker's name for a share reduced to what a ticker looks like:
 * "#AAPL" and "AAPL.US" become "AAPL", "HSBCn" becomes "HSBC".
 */
export function tickerLike(name: string): string {
  const core = name.replace(/^#/, "").split(/[._]/)[0] ?? "";
  // A lowercase tail on an uppercase name is a broker suffix ("HSBCn", "AAPLm").
  return (/^[A-Z0-9&-]+[a-z]+$/.test(core) ? core.replace(/[a-z]+$/, "") : core).toUpperCase();
}

/**
 * Of two broker symbols for the same share, the one to trade: priced in dollars,
 * then the cheapest to hold overnight, then the plainest name. A broker may list
 * the regular share next to 24-hour versions that cost far more to finance.
 */
function preferred(a: BrokerSymbol, b: BrokerSymbol): BrokerSymbol {
  const rank = (s: BrokerSymbol): number[] => [s.currency === "USD" ? 0 : 1, s.financingPctPerYear ?? Infinity, s.name.length];
  const ra = rank(a);
  const rb = rank(b);
  for (let i = 0; i < ra.length; i++) {
    if (ra[i] !== rb[i]) return (ra[i] as number) < (rb[i] as number) ? a : b;
  }
  return a;
}

export function brokerIndex(list: BrokerSymbols): BrokerIndex {
  const byIsin = new Map<string, BrokerSymbol>();
  const byTicker = new Map<string, BrokerSymbol>();
  for (const s of list.symbols) {
    if (s.isin !== null) {
      const seen = byIsin.get(s.isin);
      byIsin.set(s.isin, seen === undefined ? s : preferred(seen, s));
    }
    const key = tickerLike(s.name);
    const seen = byTicker.get(key);
    byTicker.set(key, seen === undefined ? s : preferred(seen, s));
  }
  return { server: list.server, company: list.company, byIsin, byTicker, names: new Set(list.symbols.map((s) => s.name)) };
}

/** The broker's symbol for a stock, or null when the broker does not offer it. */
export function brokerSymbolFor(stock: { symbol: string; isin: string | null }, index: BrokerIndex): BrokerSymbol | null {
  if (stock.isin !== null) {
    const hit = index.byIsin.get(stock.isin);
    if (hit !== undefined) return hit;
  }
  const byName = index.byTicker.get(stock.symbol.toUpperCase());
  if (byName === undefined) return null;
  return byName.isin === null || stock.isin === null ? byName : null;
}
