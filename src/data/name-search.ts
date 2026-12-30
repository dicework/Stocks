/**
 * Looks up stocks and coins by a few typed letters, for what is on none of the app's own
 * lists. TradingView's public scanner answers it, the address the scans read too;
 * Binance's market-data address says which coins trade against USDT there.
 *
 * Only the typed letters and digits leave this computer. Somebody is waiting for the
 * answer, so it gives up much sooner than a scan does.
 */

import { patternsFor, type Query } from "../core/search.ts";
import type { FoundCoin, FoundStock, NameSearchProvider } from "./types.ts";

const STOCK_SCAN = "https://scanner.tradingview.com/america/scan";
const COIN_SCAN = "https://scanner.tradingview.com/coin/scan";
/** Prices of the pairs that trade now: 60 KB, where the full list of pairs is 7 MB. */
const USDT_PRICES = "https://data-api.binance.vision/api/v3/ticker/price?symbolStatus=TRADING";
const TIMEOUT_MS = 6_000;
const TRIES = 2;
/** The biggest of what fits. Two letters start the short name of up to 110 stocks (measured on 2026-12-30), so the exact one is always among them. */
const ROWS = 150;

type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

/** A source answered, but with a refusal that asking again will not change. */
class Refused extends Error {}

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

export class NameSearch implements NameSearchProvider {
  readonly #fetch: FetchLike;
  readonly #pauseMs: number;

  constructor(options: { fetch?: FetchLike; pauseMs?: number } = {}) {
    this.#fetch = options.fetch ?? ((url, init) => fetch(url, init));
    this.#pauseMs = options.pauseMs ?? 500;
  }

  async #json(what: string, url: string, body?: unknown): Promise<unknown> {
    const init: RequestInit = body === undefined ? {} : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) };
    let last = "";
    for (let attempt = 0; attempt < TRIES; attempt++) {
      if (attempt > 0) await wait(this.#pauseMs * attempt);
      try {
        const res = await this.#fetch(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
        if (res.ok) return await res.json();
        last = `answered ${res.status}`;
        // Somebody who types on must not add to a source that asked to slow down.
        if (res.status < 500) throw new Refused(`${what}: ${last}`);
      } catch (error) {
        if (error instanceof Refused) throw error;
        last = error instanceof Error ? error.message : String(error);
      }
    }
    throw new Error(`${what} could not be read: ${last}`);
  }

  /** The short name and the full name are asked apart: "on" is inside thousands of names, and ON itself must not drown in them. */
  async #scan(what: string, url: string, query: Query, columns: readonly string[], size: string, filter: readonly unknown[], extra: Record<string, unknown> = {}): Promise<unknown[]> {
    const { ticker, anywhere } = patternsFor(query);
    const ask = (left: string, right: string): Promise<unknown> =>
      this.#json(what, url, {
        columns,
        options: { lang: "en" },
        filter: [{ left, operation: "match", right }, ...filter],
        sort: { sortBy: size, sortOrder: "desc" },
        range: [0, ROWS],
        ...extra,
      });
    const [symbol, name] = columns;
    return Promise.all([ask(symbol as string, ticker), ask(`${symbol},${name}`, anywhere)]);
  }

  async stocks(query: Query): Promise<FoundStock[]> {
    const kinds = [
      { left: "type", operation: "in_range", right: ["stock", "dr"] },
      { left: "typespecs", operation: "has_none_of", right: ["preferred"] },
    ];
    return toFoundStocks(await this.#scan("The search for stocks", STOCK_SCAN, query, ["name", "description", "exchange", "market_cap_basic"], "market_cap_basic", kinds));
  }

  async coins(query: Query): Promise<FoundCoin[]> {
    return toFoundCoins(await this.#scan("The search for coins", COIN_SCAN, query, ["base_currency", "base_currency_desc", "close", "market_cap_calc"], "market_cap_calc", [], { markets: ["coin"] }));
  }

  async usdtPrices(): Promise<Map<string, number>> {
    return toUsdtPrices(await this.#json("Binance's prices", USDT_PRICES));
  }
}

// ------------------------------------------------------------- reading the answers

/** The rows of several answers, each once, the biggest first. An answer in another form is an error, not "nothing found". */
function rowsOf(bodies: readonly unknown[]): { code: string; row: readonly unknown[]; size: number }[] {
  const out = new Map<string, { code: string; row: readonly unknown[]; size: number }>();
  for (const body of bodies) {
    const { data, totalCount } = (body ?? {}) as { data?: unknown; totalCount?: unknown };
    if (!Array.isArray(data) && totalCount !== 0) throw new Error("the search came back in an unknown form");
    for (const r of (Array.isArray(data) ? data : []) as { s?: unknown; d?: unknown }[]) {
      if (typeof r?.s === "string" && Array.isArray(r.d) && !out.has(r.s)) out.set(r.s, { code: r.s, row: r.d, size: num(r.d[3]) ?? 0 });
    }
  }
  return [...out.values()].sort((a, b) => b.size - a.size);
}

const text = (v: unknown): string => (typeof v === "string" ? v.trim() : "");

export function toFoundStocks(bodies: readonly unknown[]): FoundStock[] {
  const found = rowsOf(bodies).flatMap(({ code, row }): FoundStock[] => {
    const symbol = text(row[0]).toUpperCase();
    return symbol === "" ? [] : [{ symbol, providerSymbol: code, name: text(row[1]) || symbol, exchange: text(row[2]) }];
  });
  // Foreign companies trade a second time there, and nobody looks for that line first.
  const aside = (f: FoundStock): number => (f.exchange === "OTC" ? 1 : 0);
  return found.sort((a, b) => aside(a) - aside(b));
}

/** Shares and funds sold as a token, such as "Tesla Tokenized Stock": they follow a stock, so they are no answer to a search for coins. */
const NOT_A_COIN = /tokeni[sz]ed/i;

export function toFoundCoins(bodies: readonly unknown[]): FoundCoin[] {
  const taken = new Set<string>();
  return rowsOf(bodies).flatMap(({ code, row }): FoundCoin[] => {
    const symbol = text(row[0]).toUpperCase();
    if (symbol === "" || taken.has(symbol) || NOT_A_COIN.test(text(row[1]))) return [];
    taken.add(symbol);
    return [{ symbol, providerSymbol: code, name: text(row[1]) || symbol, price: num(row[2]) }];
  });
}

export function toUsdtPrices(body: unknown): Map<string, number> {
  if (!Array.isArray(body) || body.length === 0) throw new Error("Binance's prices came back empty");
  return new Map(
    (body as { symbol?: unknown; price?: unknown }[]).flatMap((t): [string, number][] => {
      const price = Number(t?.price);
      return typeof t?.symbol === "string" && t.symbol.endsWith("USDT") && price > 0 ? [[t.symbol.slice(0, -4), price]] : [];
    }),
  );
}
