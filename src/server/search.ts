/**
 * The search field's side of the dashboard server: first our own lists and the well-known
 * indexes, at once; then, when the page asks after a pause in typing, everything else that
 * trades.
 *
 * What came from outside is kept for a while, so typing the same letters again asks
 * nobody. Our own lists are read fresh every time, and are never sent anywhere.
 */

import type { SearchConfig } from "../config.ts";
import { findNamed, type Fit, isTyped, type Named, type Query, readQuery } from "../core/search.ts";
import { NameSearch } from "../data/name-search.ts";
import type { FoundCoin, FoundStock, NameSearchProvider } from "../data/types.ts";
import { findIndexes, type FoundIndex, type ListedCoin, type ListedStock, outsideCoins, outsideStocks } from "../engine/search.ts";
import { type Answer, Kept } from "./crypto.ts";

export interface SearchServiceOptions {
  config: () => SearchConfig;
  stocks: () => ListedStock[];
  coins: () => ListedCoin[];
  provider?: NameSearchProvider;
  now?: () => number;
}

type Side = "stocks" | "crypto";

/** What this computer itself knows about the typed letters. */
interface Ours {
  results: (Named & { fit: Fit })[];
  indexes: FoundIndex[];
  /** What fits but has no place, of each. */
  more: number;
  moreIndexes: number;
  /** The first of them is exactly what was typed. */
  sure: boolean;
  /** An index fits better than the first one of our lists. */
  indexFirst: boolean;
  askOutside: boolean;
}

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
   * `what` is "" for our own lists and the indexes, and "outside" for the rest. `first`: the
   * first one from outside fits better than all of ours.
   */
  async read(what: string, params: URLSearchParams): Promise<Answer> {
    const side = params.get("side");
    if (side !== "stocks" && side !== "crypto") return { status: 400, body: { error: "side must be stocks or crypto" } };
    const typed = (params.get("q") ?? "").trim();
    const { minLetters, maxLetters } = this.#options.config();
    if (typed.length > maxLetters) return { status: 400, body: { error: `Type at most ${maxLetters} letters` } };
    const query = ALLOWED.test(typed) ? readQuery(typed) : null;
    if (query === null) return { status: 400, body: { error: "Type letters or digits" } };
    if (what === "") return { status: 200, body: { ...this.#ours(side, query), pauseMs: this.#options.config().pauseMs } };
    if (what !== "outside") return { status: 404, body: { error: "not found" } };
    if (query.letters.length < minLetters) return { status: 400, body: { error: `Type at least ${minLetters} letters` } };
    return { status: 200, body: await this.#outside(side, query) };
  }

  #listed(side: Side): readonly Named[] {
    return side === "stocks" ? this.#options.stocks() : this.#options.coins();
  }

  /** Indexes are looked for on the Stocks side, and not with one letter: that is the start of too many. */
  #ours(side: Side, query: Query): Ours {
    const { maxResults, indexPlaces, outsidePlaces, minLetters } = this.#options.config();
    const askOutside = query.letters.length >= minLetters;
    const listed = findNamed(this.#listed(side), query);
    const known = side === "stocks" && askOutside ? findIndexes(query) : [];
    const indexes = known.slice(0, indexPlaces);
    const results = listed.slice(0, maxResults - indexes.length - (askOutside ? outsidePlaces : 0));
    const typed = listed[0] !== undefined && isTyped(listed[0], query);
    const indexTyped = indexes[0]?.fit === 0;
    return {
      results,
      indexes,
      more: listed.length - results.length,
      moreIndexes: known.length - indexes.length,
      sure: typed || indexTyped,
      indexFirst: indexes.length > 0 && !typed && (indexTyped || listed[0] === undefined || listed[0].fit === 3),
      askOutside,
    };
  }

  /** A source that fails is a sentence in the answer, not an error: our own lists still work. */
  async #outside(side: Side, query: Query): Promise<unknown> {
    const { maxResults, maxCoinPriceGapPct } = this.#options.config();
    try {
      let found: Named[];
      if (side === "stocks") {
        found = outsideStocks((await this.#keep(side, query, () => this.#provider.stocks(query))) as FoundStock[], this.#options.stocks());
      } else {
        const [coins, prices] = await Promise.all([this.#keep(side, query, () => this.#provider.coins(query)), this.#usdtPrices()]);
        found = outsideCoins(coins as FoundCoin[], this.#options.coins(), prices, maxCoinPriceGapPct);
      }
      const ours = this.#ours(side, query);
      const results = findNamed(found, query).slice(0, maxResults - ours.results.length - ours.indexes.length);
      // One of ours goes first, unless only the other has exactly the short name typed: some joke
      // coin is called BITCOIN. An index only goes first where it fits as well: "dow" is Dow Inc.
      const mustBeat = ours.indexFirst ? (ours.indexes[0]?.fit ?? 0) : ours.results.length > 0 ? 1 : Number.POSITIVE_INFINITY;
      const first = !ours.sure && results[0] !== undefined && results[0].fit < mustBeat;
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
