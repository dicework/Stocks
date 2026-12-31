/**
 * What the search field knows: every stock on the four Stocks tabs with what each tab says
 * about it, every coin of the last scan, the well-known market indexes, and how things found
 * outside those lists are told apart from them.
 *
 * It repeats what the tabs already decided and judges nothing itself. An index, or something
 * found outside, carries no label at all, because the app never judged it.
 */

import { type Fit, fitOf, isTyped, type Named, type Query, readQuery, startsName } from "../core/search.ts";
import type { FoundCoin, FoundStock } from "../data/types.ts";
import type { Status } from "./decision.ts";
import { INDEXES, type MarketIndex } from "./indexes.ts";
import type { TrendLabel } from "./trend-label.ts";

/** In the order a result leads to them. Gold mines comes last: it is the one tab without a panel per company. */
export const STOCK_TABS = ["trends", "momentum", "dip", "gold"] as const;
export type StockTab = (typeof STOCK_TABS)[number];

/** `passes`: on the Gold mines list. `mine`: a position the owner confirmed that is not on that tab's list today. */
export type PlaceStatus = Status | TrendLabel | "passes" | "mine";

export interface Place {
  tab: StockTab;
  status: PlaceStatus;
}

/** One line of one tab. */
export interface ListRow extends Place {
  symbol: string;
  name: string | null;
  marketCap: number | null;
}

export interface ListedStock extends Named {
  places: Place[];
}

export interface ListedCoin extends Named {
  /** Why the altcoin strategies may not buy it; null when they may. */
  refused: string | null;
}

/** One entry per stock with all its tabs, the biggest company first. The first row of a tab counts, so give a scan's rows before the positions. */
export function mergeRows(rows: readonly ListRow[]): ListedStock[] {
  const known = new Map<string, { name: string | null; size: number; places: Map<StockTab, PlaceStatus> }>();
  for (const r of rows) {
    const stock = known.get(r.symbol) ?? { name: null, size: 0, places: new Map<StockTab, PlaceStatus>() };
    known.set(r.symbol, stock);
    stock.name ??= r.name;
    stock.size = Math.max(stock.size, r.marketCap ?? 0);
    if (!stock.places.has(r.tab)) stock.places.set(r.tab, r.status);
  }
  return [...known]
    .sort(([a, x], [b, y]) => y.size - x.size || (a < b ? -1 : 1))
    .map(([symbol, s]) => ({
      symbol,
      name: s.name ?? symbol,
      places: STOCK_TABS.flatMap((tab) => {
        const status = s.places.get(tab);
        return status === undefined ? [] : [{ tab, status }];
      }),
    }));
}

/** The coins of the last scan, Bitcoin first, then the biggest. */
export function listedCoins(coins: readonly { symbol: string; name: string; marketCap: number | null; refused: string | null }[]): ListedCoin[] {
  return [
    { symbol: "BTC", name: "Bitcoin", refused: null },
    ...[...coins].sort((a, b) => (b.marketCap ?? 0) - (a.marketCap ?? 0)).map(({ symbol, name, refused }) => ({ symbol, name, refused })),
  ];
}

/** `fit` is 0 when exactly this index was typed, by its short name or any of its names. */
export type FoundIndex = Omit<MarketIndex, "also"> & { fit: Fit };

/** With fewer letters only the start of a name counts: "com" is on the way to Comcast, not to the Nasdaq Composite. */
const ANY_WORD_FROM = 5;

/**
 * The indexes that fit, the best first and the best known first between equals. The word
 * "index" itself does not count, so "dax index" finds the DAX and "indexes" finds them all.
 * A country finds its indexes once it is typed in full.
 */
export function findIndexes(query: Query, indexes: readonly MarketIndex[] = INDEXES): FoundIndex[] {
  const words = query.words.replace(/(^| )(index|indexes|indices)$/, "");
  const typed = words === query.words ? query : readQuery(words);
  return indexes
    .flatMap(({ also, ...index }): FoundIndex[] => {
      const fit = typed === null ? 2 : indexFit(index, also, typed);
      return fit === null ? [] : [{ ...index, fit }];
    })
    .sort((a, b) => a.fit - b.fit);
}

function indexFit(index: Omit<MarketIndex, "also">, also: readonly string[], query: Query): Fit | null {
  const names = [index.name, ...also].map((name): Named => ({ symbol: index.symbol, name }));
  if (names.some((n) => isTyped(n, query))) return 0;
  const fits = names.map((n) => {
    const fit = fitOf(n, query);
    return fit === 2 && query.letters.length < ANY_WORD_FROM && !startsName(n, query) ? null : fit;
  });
  if (fits.includes(1)) return 1;
  return fits.includes(2) || isTyped({ symbol: "", name: index.place }, query) ? 2 : null;
}

export interface OutsideStock extends Named {
  exchange: string;
  /** What TradingView's chart is opened with. */
  chart: string;
}

export interface OutsideCoin extends Named {
  chart: string;
  /** Whether it trades against USDT on Binance, so that it can become a favourite; null when Binance did not answer. */
  onBinance: boolean | null;
}

export function outsideStocks(found: readonly FoundStock[], listed: readonly Named[]): OutsideStock[] {
  const ours = new Set(listed.map((x) => x.symbol));
  return found.filter((f) => !ours.has(f.symbol)).map((f) => ({ symbol: f.symbol, name: f.name, exchange: f.exchange, chart: f.providerSymbol }));
}

/**
 * Small coins borrow the short names of big ones. When the prices are far apart, Binance's
 * coin is a different one, and adding it would follow the wrong coin.
 */
export function outsideCoins(found: readonly FoundCoin[], listed: readonly Named[], prices: ReadonlyMap<string, number> | null, maxPriceGapPct: number): OutsideCoin[] {
  const ours = new Set(listed.map((x) => x.symbol));
  return found
    .filter((f) => !ours.has(f.symbol))
    .map((f) => {
      const own = prices?.get(f.symbol);
      const same = own !== undefined && f.price !== null && f.price > 0 && Math.abs(own / f.price - 1) * 100 <= maxPriceGapPct;
      return { symbol: f.symbol, name: f.name, chart: same ? `BINANCE:${f.symbol}USDT` : f.providerSymbol, onBinance: prices === null ? null : same };
    });
}
