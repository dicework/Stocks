/**
 * The search field's side of the dashboard server: first our own lists, at once; then,
 * when the page asks after a pause in typing, everything else that trades.
 *
 * What came from outside is kept for a while, so typing the same letters again asks
 * nobody. Our own lists are read fresh every time, and are never sent anywhere.
 */

import type { SearchConfig } from "../config.ts";
import { findNamed, isTyped, type Named, type Query, readQuery } from "../core/search.ts";
import { NameSearch } from "../data/name-search.ts";
import type { FoundCoin, FoundStock, NameSearchProvider } from "../data/types.ts";
import { type ListedCoin, type ListedStock, outsideCoins, outsideStocks } from "../engine/search.ts";
import { type Answer, Kept } from "./crypto.ts";

export interface SearchServiceOptions {
  config: () => SearchConfig;
  stocks: () => ListedStock[];
  coins: () => ListedCoin[];
  provider?: NameSearchProvider;
  now?: () => number;
}

type Side = "stocks" | "crypto";

const MINUTE = 60_000;
/** After Binance did not answer, the wait before it is asked again. */
const RETRY_MS = 15_000;
/** A few hundred short lists at most; the oldest goes first. */
const MAX_KEPT = 200;
/** Letters of any language, digits, and the signs that company and coin names are written with. */
const ALLOWED = /^[\p{L}\p{M}\p{N}\s.,&'’+/()!$:-]+$/u;

const errorMessage = (error: unknown): string => (error instanceof Error ? error.message : String(error));

export class SearchService {
  readonly #options: SearchServiceOptions;
  readonly #provider: NameSearchProvider;
  readonly #now: () => number;
  readonly #found = new Map<string, { at: number; answer: Promise<readonly (FoundStock | FoundCoin)[]> }>();
  readonly #prices: Kept<Map<string, number>>;
  #pricesWait = 0;

  constructor(options: SearchServiceOptions) {
    this.#options = options;
    this.#provider = options.provider ?? new NameSearch();
    this.#now = options.now ?? Date.now;
    this.#prices = new Kept(() => this.#provider.usdtPrices(), this.#now);
  }

  /**
   * `what` is "" for our own lists and "outside" for the rest. `sure`: our first result is
   * exactly what was typed. `first`: the first one from outside fits better than ours.
   */
  async read(what: string, params: URLSearchParams): Promise<Answer> {
    const side = params.get("side");
    if (side !== "stocks" && side !== "crypto") return { status: 400, body: { error: "side must be stocks or crypto" } };
    const typed = (params.get("q") ?? "").trim();
    const { minLetters, maxLetters } = this.#options.config();
    if (typed.length > maxLetters) return { status: 400, body: { error: `Type at most ${maxLetters} letters` } };
    const query = ALLOWED.test(typed) ? readQuery(typed) : null;
    if (query === null) return { status: 400, body: { error: "Type letters or digits" } };
    if (what === "") return { status: 200, body: this.#own(side, query) };
    if (what !== "outside") return { status: 404, body: { error: "not found" } };
    if (query.letters.length < minLetters) return { status: 400, body: { error: `Type at least ${minLetters} letters` } };
    return { status: 200, body: await this.#outside(side, query) };
  }

  #listed(side: Side): readonly Named[] {
    return side === "stocks" ? this.#options.stocks() : this.#options.coins();
  }

  #own(side: Side, query: Query): unknown {
    const { maxResults, outsidePlaces, minLetters, pauseMs } = this.#options.config();
    const askOutside = query.letters.length >= minLetters;
    const found = findNamed(this.#listed(side), query);
    const results = found.slice(0, maxResults - (askOutside ? outsidePlaces : 0));
    return { results, sure: found.length > 0 && isTyped(found[0] as Named, query), more: found.length - results.length, askOutside, pauseMs };
  }

  /** A source that fails is a sentence in the answer, not an error: our own lists still work. */
  async #outside(side: Side, query: Query): Promise<unknown> {
    const { maxResults, outsidePlaces, maxCoinPriceGapPct } = this.#options.config();
    try {
      let found: Named[];
      if (side === "stocks") {
        found = outsideStocks((await this.#keep(side, query, () => this.#provider.stocks(query))) as FoundStock[], this.#options.stocks());
      } else {
        const [coins, prices] = await Promise.all([this.#keep(side, query, () => this.#provider.coins(query)), this.#usdtPrices()]);
        found = outsideCoins(coins as FoundCoin[], this.#options.coins(), prices, maxCoinPriceGapPct);
      }
      const own = findNamed(this.#listed(side), query);
      const results = findNamed(found, query).slice(0, maxResults - Math.min(own.length, maxResults - outsidePlaces));
      // One of ours goes first, unless only the other has exactly the short name typed: some joke coin is called BITCOIN.
      const first = own[0] === undefined || (results[0]?.fit === 0 && !isTyped(own[0], query));
      return { results, first, problem: null };
    } catch (error) {
      return { results: [], first: false, problem: errorMessage(error) };
    }
  }

  async #keep(side: Side, query: Query, ask: () => Promise<readonly (FoundStock | FoundCoin)[]>): Promise<readonly (FoundStock | FoundCoin)[]> {
    const key = `${side}|${query.words}`;
    const kept = this.#found.get(key);
    if (kept !== undefined && this.#now() - kept.at < this.#options.config().keepMinutes * MINUTE) return kept.answer;
    const answer = ask();
    this.#found.delete(key);
    this.#found.set(key, { at: this.#now(), answer });
    // A failure is not an answer: the next one who asks tries again.
    answer.catch(() => {
      if (this.#found.get(key)?.answer === answer) this.#found.delete(key);
    });
    while (this.#found.size > MAX_KEPT) this.#found.delete(this.#found.keys().next().value as string);
    return answer;
  }

  /** Null when Binance gave no prices, or only ones that are too old by now. */
  async #usdtPrices(): Promise<ReadonlyMap<string, number> | null> {
    const keepMs = this.#options.config().keepMinutes * MINUTE;
    const { value, at, problem } = await this.#prices.get(this.#pricesWait || keepMs);
    this.#pricesWait = problem === null ? 0 : RETRY_MS;
    return value !== null && at !== null && this.#now() - at <= 2 * keepMs ? value : null;
  }
}
