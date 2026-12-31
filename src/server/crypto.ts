/**
 * The Crypto side of the dashboard server: live prices, news, the choices made on the
 * page, and the scan that runs by itself once a day.
 *
 * Live figures are asked for only while someone looks at the page, and shared between
 * open pages. The daily scan never interrupts another job; it waits for the next minute.
 */

import { spawn } from "node:child_process";
import { join } from "node:path";
import { createInterface } from "node:readline";

import { addFavourite, chooseSettings, chooseSwitch, cryptoCoin, cryptoPair, cryptoScanDue, cryptoState, cryptoSymbols, loadCryptoScan, removeFavourite, runCryptoScan } from "../app-crypto.ts";
import type { AppConfig } from "../config.ts";
import { CryptoData } from "../data/crypto.ts";
import type { CryptoDataProvider, CryptoMarketNumbers, CryptoMood, Headline, LivePrice } from "../data/types.ts";
import { PROJECT_ROOT } from "../settings.ts";

export interface Answer {
  status: number;
  body: unknown;
}

type Log = (message: string) => void;

export interface CryptoServiceOptions {
  config: () => AppConfig;
  /** Whether any job is running; only one may at a time. */
  busy: () => boolean;
  start: (kind: "crypto" | "crypto-backtest", work: (log: Log) => Promise<void>) => unknown;
  provider?: CryptoDataProvider;
  now?: () => number;
}

const MINUTE = 60_000;
const MARKET_MS = 5 * MINUTE;
const MOOD_MS = 60 * MINUTE;
const NEWS_MS = 3 * MINUTE;
/** After a scan by itself failed, the wait before the next try. */
const RETRY_MS = 15 * MINUTE;

const errorMessage = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/**
 * Keeps the last good answer for a while. When a source stops answering, the old answer
 * stays, with its age and the problem, so the page can say how old it is.
 */
export class Kept<T> {
  readonly #load: () => Promise<T>;
  readonly #now: () => number;
  #value: T | null = null;
  #at: number | null = null;
  #triedAt = Number.NEGATIVE_INFINITY;
  #problem: string | null = null;
  #running: Promise<void> | null = null;

  constructor(load: () => Promise<T>, now: () => number) {
    this.#load = load;
    this.#now = now;
  }

  async get(maxAgeMs: number): Promise<{ value: T | null; at: number | null; problem: string | null }> {
    if (this.#running !== null) await this.#running;
    else if (this.#now() - this.#triedAt >= maxAgeMs) {
      this.#triedAt = this.#now();
      this.#running = this.#load().then(
        (value) => {
          this.#value = value;
          this.#at = this.#now();
          this.#problem = null;
        },
        (error: unknown) => {
          this.#problem = errorMessage(error);
        },
      );
      await this.#running;
      this.#running = null;
    }
    return { value: this.#value, at: this.#at, problem: this.#problem };
  }
}

export class CryptoService {
  readonly #options: CryptoServiceOptions;
  readonly #provider: CryptoDataProvider;
  readonly #now: () => number;
  readonly #prices: Kept<Map<string, LivePrice>>;
  readonly #market: Kept<CryptoMarketNumbers>;
  readonly #mood: Kept<CryptoMood>;
  readonly #news: Kept<Headline[]>;
  #timer: ReturnType<typeof setInterval> | null = null;
  #lastTry = Number.NEGATIVE_INFINITY;
  #stopWork: (() => void) | null = null;

  constructor(options: CryptoServiceOptions) {
    this.#options = options;
    this.#provider = options.provider ?? new CryptoData();
    this.#now = options.now ?? Date.now;
    this.#prices = new Kept(() => this.#livePrices(), this.#now);
    this.#market = new Kept(() => this.#provider.marketNumbers(), this.#now);
    this.#mood = new Kept(() => this.#provider.mood(), this.#now);
    this.#news = new Kept(() => this.#provider.cryptoNews(), this.#now);
  }

  /** One coin the exchange no longer knows makes the short request fail; the full list then still has the others. */
  async #livePrices(): Promise<Map<string, LivePrice>> {
    const symbols = cryptoSymbols();
    try {
      return await this.#provider.livePrices(symbols);
    } catch {
      const all = await this.#provider.livePrices(null);
      return new Map(symbols.flatMap((s) => (all.has(s) ? [[s, all.get(s) as LivePrice] as const] : [])));
    }
  }

  /** Looks every minute whether the day's scan is due. */
  watch(): void {
    this.scanIfDue();
    this.#timer = setInterval(() => this.scanIfDue(), MINUTE);
  }

  stop(): void {
    if (this.#timer !== null) clearInterval(this.#timer);
    this.#timer = null;
    this.#stopWork?.();
  }

  scanIfDue(): boolean {
    const { autoScan, scanDelayMinutes } = this.#options.config().crypto;
    const now = this.#now();
    if (!autoScan || this.#options.busy() || now - this.#lastTry < RETRY_MS || !cryptoScanDue(loadCryptoScan(), now, scanDelayMinutes)) return false;
    this.#lastTry = now;
    this.#scan();
    return true;
  }

  #scan(): unknown {
    const config = this.#options.config();
    return this.#options.start("crypto", (log) => runCryptoScan(config, this.#provider, log).then(() => undefined));
  }

  /** In a program of its own: it keeps a processor busy for a minute, and the page must stay usable. */
  #backtest(): unknown {
    return this.#options.start(
      "crypto-backtest",
      (log) =>
        new Promise((resolve, reject) => {
          const child = spawn(process.execPath, [join(PROJECT_ROOT, "src", "cli", "crypto-backtest.ts")], { cwd: PROJECT_ROOT, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
          this.#stopWork = () => child.kill();
          const errors: string[] = [];
          createInterface({ input: child.stdout }).on("line", log);
          createInterface({ input: child.stderr }).on("line", (line) => errors.push(line));
          child.on("error", reject);
          child.on("close", (code) => {
            this.#stopWork = null;
            if (code === 0) resolve();
            else reject(new Error(errors.find((l) => /error/i.test(l))?.replace(/^\w*Error:\s*/, "") ?? "The past results could not be worked out"));
          });
        }),
    );
  }

  async read(what: string, query: URLSearchParams): Promise<Answer> {
    const config = this.#options.config();
    if (what === "") return { status: 200, body: cryptoState(config) };
    if (what === "live") {
      // A little under the page's own rhythm, so every refresh of the page brings new prices.
      const [prices, market, mood] = await Promise.all([this.#prices.get(config.crypto.liveSeconds * 1000 - 1500), this.#market.get(MARKET_MS), this.#mood.get(MOOD_MS)]);
      return { status: 200, body: { prices: Object.fromEntries(prices.value ?? []), at: prices.at, problem: prices.problem, market: market.value, mood: mood.value, scan: loadCryptoScan()?.candlesAt } };
    }
    if (what === "news") {
      const news = await this.#news.get(NEWS_MS);
      return { status: 200, body: { news: news.value ?? [], at: news.at, problem: news.problem } };
    }
    if (what === "coin") {
      const coin = cryptoCoin(config, (query.get("symbol") ?? "").toUpperCase());
      return coin === null ? { status: 404, body: { error: "This coin was not part of the last scan" } } : { status: 200, body: coin };
    }
    if (what === "compare") {
      const [first, second] = ["first", "second"].map((k) => (query.get(k) ?? "").toUpperCase()) as [string, string];
      if (first === second) return { status: 400, body: { error: "Choose two different coins" } };
      const pair = cryptoPair(config, first, second);
      return pair === null ? { status: 404, body: { error: "One of these coins was not part of the last scan" } } : { status: 200, body: pair };
    }
    return { status: 404, body: { error: "not found" } };
  }

  async act(what: string, body: Record<string, unknown>): Promise<Answer> {
    if (what === "scan" || what === "backtest") {
      if (this.#options.busy()) return { status: 409, body: { error: "Something is already running; wait for it to finish" } };
      return { status: 202, body: { job: what === "scan" ? this.#scan() : this.#backtest() } };
    }
    try {
      if (what === "settings") chooseSettings(String(body.strategy), body.values);
      else if (what === "switch") chooseSwitch(body.on);
      else if (what === "favourite") {
        if (body.on === false) removeFavourite(String(body.symbol));
        else await addFavourite(String(body.symbol), this.#provider, this.#options.config());
      } else return { status: 404, body: { error: "not found" } };
    } catch (error) {
      return { status: 400, body: { error: errorMessage(error) } };
    }
    return { status: 200, body: cryptoState(this.#options.config()) };
  }
}
