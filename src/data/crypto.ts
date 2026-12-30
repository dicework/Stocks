/**
 * Crypto prices, market numbers and news. Every source is public and needs no key:
 *   - Binance's market-data address for pairs, daily candles and live prices,
 *   - TradingView's coin list for each coin's total value and volume on all exchanges,
 *     its CRYPTOCAP figures for the whole market, and its crypto headlines,
 *   - alternative.me for the Fear and Greed index.
 * Nothing here can place an order: the address serves market data only.
 */

import { type CoinBar, DAY_MS } from "../core/coin-history.ts";
import { toHeadlines } from "./tradingview.ts";
import type { CoinListing, CryptoDataProvider, CryptoMarketNumbers, CryptoMood, Headline, LivePrice } from "./types.ts";

const BINANCE = "https://data-api.binance.vision/api/v3";
const COIN_SCAN = "https://scanner.tradingview.com/coin/scan";
const GLOBAL_SCAN = "https://scanner.tradingview.com/global/scan";
const NEWS = "https://news-headlines.tradingview.com/v2/headlines?client=web&lang=en&category=crypto";
const MOOD = "https://api.alternative.me/fng/";
const TIMEOUT_MS = 20_000;
const TRIES = 4;
const PAGE = 1000;
const PRICES_AT_ONCE = 100;
/** Coins worth less than this are not named under a headline. */
const NAMED_FROM_MARKET_CAP = 1_000_000;

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

/** A source answered, but with a refusal that asking again will not change. */
class Refused extends Error {}

export class CryptoData implements CryptoDataProvider {
  readonly #fetch: FetchLike;
  readonly #pauseMs: number;
  /** TradingView's own codes for coins, read once a day, and when that was. */
  #codes: ReadonlyMap<string, string> = new Map();
  #codesAt = Number.NEGATIVE_INFINITY;

  constructor(options: { fetch?: FetchLike; pauseMs?: number } = {}) {
    this.#fetch = options.fetch ?? ((url, init) => fetch(url, init));
    this.#pauseMs = options.pauseMs ?? 1500;
  }

  /** Asks again after a dropped connection, a busy server or Binance's "slow down". */
  async #json(what: string, url: string, init: RequestInit = {}): Promise<unknown> {
    let last = "";
    for (let attempt = 0; attempt < TRIES; attempt++) {
      if (attempt > 0) await wait(this.#pauseMs * attempt);
      try {
        const res = await this.#fetch(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
        if (res.ok) return await res.json();
        last = `answered ${res.status}`;
        if (res.status === 429 || res.status === 418) await wait(this.#pauseMs * 10);
        else if (res.status < 500) throw new Refused(`${what}: ${last}`);
      } catch (error) {
        if (error instanceof Refused) throw error;
        last = error instanceof Error ? error.message : String(error);
      }
    }
    throw new Error(`${what} could not be read: ${last}`);
  }

  async coinListings(minMarketCap: number): Promise<CoinListing[]> {
    return toListings(await this.#coinList(minMarketCap));
  }

  async #coinList(minMarketCap: number): Promise<unknown> {
    const body = {
      columns: ["base_currency", "base_currency_desc", "close", "market_cap_calc", "24h_vol_cmc", "crypto_common_categories"],
      options: { lang: "en" },
      // Below the limit there are thousands of coins no filter would pass.
      filter: [{ left: "market_cap_calc", operation: "greater", right: minMarketCap }],
      sort: { sortBy: "market_cap_calc", sortOrder: "desc" },
      markets: ["coin"],
      range: [0, 2000],
    };
    return this.#json("The coin list", COIN_SCAN, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  }

  async usdtPairs(): Promise<Map<string, boolean>> {
    return toPairs(await this.#json("Binance's list of pairs", `${BINANCE}/exchangeInfo?permissions=SPOT`));
  }

  async coinCandles(symbol: string, count: number | null): Promise<CoinBar[]> {
    const url = (extra: string): string => `${BINANCE}/klines?symbol=${encodeURIComponent(symbol)}USDT&interval=1d&${extra}`;
    if (count !== null) return toCoinBars(await this.#json(`${symbol}'s prices`, url(`limit=${Math.min(count, PAGE)}`)));
    const all: CoinBar[] = [];
    for (;;) {
      const from = all.length === 0 ? 0 : (all[all.length - 1] as CoinBar).time + DAY_MS;
      const page = toCoinBars(await this.#json(`${symbol}'s prices`, url(`limit=${PAGE}&startTime=${from}`)));
      all.push(...page);
      if (page.length < PAGE) return all;
    }
  }

  async livePrices(symbols: readonly string[] | null): Promise<Map<string, LivePrice>> {
    if (symbols === null) return toLivePrices(await this.#json("Live prices", `${BINANCE}/ticker/24hr?type=MINI`));
    const out = new Map<string, LivePrice>();
    for (let i = 0; i < symbols.length; i += PRICES_AT_ONCE) {
      const list = JSON.stringify(symbols.slice(i, i + PRICES_AT_ONCE).map((s) => `${s}USDT`));
      const page = toLivePrices(await this.#json("Live prices", `${BINANCE}/ticker/24hr?type=MINI&symbols=${encodeURIComponent(list)}`));
      for (const [symbol, price] of page) out.set(symbol, price);
    }
    return out;
  }

  async marketNumbers(): Promise<CryptoMarketNumbers> {
    const body = { symbols: { tickers: ["CRYPTOCAP:TOTAL", "CRYPTOCAP:TOTAL3", "CRYPTOCAP:BTC.D"] }, columns: ["close", "Perf.1M"] };
    return toMarketNumbers(await this.#json("The market's total value", GLOBAL_SCAN, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }));
  }

  async mood(): Promise<CryptoMood> {
    return toMood(await this.#json("The Fear and Greed index", MOOD));
  }

  async cryptoNews(): Promise<Headline[]> {
    const body = (await this.#json("Crypto news", NEWS)) as { items?: unknown };
    const news = toHeadlines(body.items).filter((h) => isAboutCrypto(h) && isReadable(h));
    if (Date.now() - this.#codesAt >= DAY_MS) {
      try {
        this.#codes = toCoinCodes(await this.#coinList(NAMED_FROM_MARKET_CAP));
        this.#codesAt = Date.now();
      } catch {
        // The headlines are still worth showing; the coins they name are tried again with the next read.
      }
    }
    return news.map((h) => ({ ...h, relatedSymbols: coinsNamed(h.relatedSymbols, this.#codes) }));
  }
}

// ------------------------------------------------------------- reading the answers

const rowsOf = (body: unknown): { s: string; d: unknown[] }[] => {
  const data = (body as { data?: unknown } | null)?.data;
  return Array.isArray(data) ? (data as { s: string; d: unknown[] }[]).filter((r) => Array.isArray(r?.d)) : [];
};

export function toListings(body: unknown): CoinListing[] {
  return rowsOf(body).flatMap(({ d }) => {
    const symbol = typeof d[0] === "string" ? d[0].toUpperCase() : "";
    if (symbol === "") return [];
    return [
      {
        symbol,
        name: typeof d[1] === "string" && d[1] !== "" ? d[1] : symbol,
        price: num(d[2]),
        marketCap: num(d[3]),
        dollarVolume: num(d[4]),
        categories: Array.isArray(d[5]) ? d[5].filter((c): c is string => typeof c === "string") : [],
      },
    ];
  });
}

/**
 * TradingView gives a coin its own code where a short name is taken: TAO is CRYPTO:TAOBUSD.
 * The rows come largest first, and the largest coin keeps a short name that several share,
 * so a headline about a small namesake is not shown under the big one.
 */
export function toCoinCodes(body: unknown): Map<string, string> {
  const out = new Map<string, string>();
  const taken = new Set<string>();
  for (const { s, d } of rowsOf(body)) {
    const symbol = typeof d[0] === "string" ? d[0].toUpperCase() : "";
    if (symbol === "" || typeof s !== "string" || taken.has(symbol)) continue;
    taken.add(symbol);
    out.set(s, symbol);
  }
  return out;
}

/** The coins behind a headline's tags, by the short names used here. A code nobody knows is left out, never guessed. */
export const coinsNamed = (tags: readonly string[], codes: ReadonlyMap<string, string>): string[] => [...new Set(tags.flatMap((t) => codes.get(t) ?? []))];

export function toPairs(body: unknown): Map<string, boolean> {
  const symbols = (body as { symbols?: unknown } | null)?.symbols;
  if (!Array.isArray(symbols) || symbols.length === 0) throw new Error("Binance's list of pairs came back empty");
  const out = new Map<string, boolean>();
  for (const s of symbols as { baseAsset?: unknown; quoteAsset?: unknown; status?: unknown }[]) {
    if (s.quoteAsset === "USDT" && typeof s.baseAsset === "string") out.set(s.baseAsset, s.status === "TRADING");
  }
  return out;
}

/** Candles whose numbers cannot be right are refused, not repaired: a gap is noticed later, a wrong price is not. */
export function toCoinBars(body: unknown): CoinBar[] {
  if (!Array.isArray(body)) throw new Error("the candles came back in an unknown form");
  return (body as unknown[][]).flatMap((k) => {
    const [time, open, high, low, close, volume, , dollars] = k.map(Number);
    const bar = { time, open, high, low, close, volume, dollars } as CoinBar;
    const sound = Object.values(bar).every(Number.isFinite) && bar.low > 0 && bar.high >= Math.max(bar.open, bar.close) && bar.low <= Math.min(bar.open, bar.close) && bar.time % DAY_MS === 0;
    return sound ? [bar] : [];
  });
}

export function toLivePrices(body: unknown): Map<string, LivePrice> {
  const out = new Map<string, LivePrice>();
  if (!Array.isArray(body)) return out;
  for (const t of body as { symbol?: unknown; lastPrice?: unknown; openPrice?: unknown }[]) {
    if (typeof t.symbol !== "string" || !t.symbol.endsWith("USDT")) continue;
    const price = Number(t.lastPrice);
    const open = Number(t.openPrice);
    if (price > 0 && open > 0) out.set(t.symbol.slice(0, -4), { price, dayPct: (price / open - 1) * 100 });
  }
  return out;
}

export function toMarketNumbers(body: unknown): CryptoMarketNumbers {
  const rows = new Map(rowsOf(body).map((r) => [r.s, r.d]));
  const at = (symbol: string, column: number): number | null => num(rows.get(symbol)?.[column]);
  const share = at("CRYPTOCAP:BTC.D", 0);
  const sharePct = at("CRYPTOCAP:BTC.D", 1);
  return {
    total: at("CRYPTOCAP:TOTAL", 0),
    totalMonthPct: at("CRYPTOCAP:TOTAL", 1),
    altcoins: at("CRYPTOCAP:TOTAL3", 0),
    altcoinsMonthPct: at("CRYPTOCAP:TOTAL3", 1),
    bitcoinShare: share,
    // The source gives the change of the share in percent of itself; people read a share in points.
    bitcoinShareMonthPoints: share === null || sharePct === null ? null : share - share / (1 + sharePct / 100),
  };
}

export function toMood(body: unknown): CryptoMood {
  const first = ((body as { data?: unknown } | null)?.data as { value?: unknown; value_classification?: unknown }[] | undefined)?.[0];
  const value = Number(first?.value);
  if (first === undefined || !Number.isFinite(value) || value < 0 || value > 100) throw new Error("the Fear and Greed index came back without a value");
  return { value, label: typeof first.value_classification === "string" ? first.value_classification : "" };
}

const CRYPTO_WORDS = /bitcoin|\bbtc\b|crypto|ethereum|\beth\b|blockchain|stablecoin|altcoin|\bdefi\b|token|\bcoins?\b|solana|\bxrp\b|ripple|dogecoin|binance|coinbase|tether|\busd[ct]\b|\bnfts?\b|web3|on-?chain|digital asset|virtual asset/i;
const CRYPTO_OUTLETS = /coin|crypto|btc|bitcoin|the block|bloomingbit|u\.today|chainwire|brave new|binance|decrypt/i;

/** The English feed now and then carries a headline in Chinese or another script. */
export const isReadable = (h: Headline): boolean => !/[^\P{L}\p{Script=Latin}]{3}/u.test(h.title);

/** The crypto feed also carries general market notes, such as the Nikkei's close. */
export const isAboutCrypto = (h: Headline): boolean => CRYPTO_WORDS.test(h.title) || (h.source !== null && CRYPTO_OUTLETS.test(h.source));
