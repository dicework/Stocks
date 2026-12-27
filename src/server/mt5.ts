/**
 * The server's live link to MetaTrader 5.
 *
 * While MT5 is switched on it keeps the read-only bridge running, keeps the
 * broker's list of shares current, looks up held stocks by ISIN, and turns the
 * latest reading into the dashboard's account view. It never trades.
 */

import { loadBrokerSymbols, type Mt5Live } from "../app.ts";
import type { AppConfig } from "../config.ts";
import { type BrokerSymbols, mt5InUse, type Mt5Reading, Mt5Watcher, parseSymbols, runBridge } from "../data/mt5.ts";
import { TradingViewProvider } from "../data/tradingview.ts";
import type { Fundamentals } from "../data/types.ts";
import { type BrokerIndex, brokerIndex } from "../engine/broker.ts";
import { EVENT_LABELS, RED_FLAGS } from "../engine/jev.ts";
import type { Candidate, ScanResult } from "../pipeline/scan.ts";
import { accountView, identifyHoldings, type StockContext } from "../portfolio/mt5.ts";
import { paths, writeJsonAtomic } from "../store/files.ts";

const WEEK = 7 * 86_400_000;

/** The chart and news facts a scan holds about one stock, for the alerts on a held position. */
function contextOf(c: Candidate, asOfDate: string): StockContext {
  const s = c.technical.snapshot;
  return {
    asOfDate,
    close: s.close,
    smaMid: s.smaMid,
    smaMidPeriod: s.smaPeriods.mid,
    atr: s.atr,
    earningsDate: c.fundamentals.earningsDate,
    newsFlags: c.jev === null ? [] : c.jev.detected.filter((id) => RED_FLAGS.includes(id)).map((id) => EVENT_LABELS[id]),
  };
}

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 === 1 ? (sorted[mid] as number) : ((sorted[mid - 1] as number) + (sorted[mid] as number)) / 2;
}

export class Mt5Service {
  #config: AppConfig;
  #watcher: Mt5Watcher | null = null;
  #reading: Mt5Reading | null = null;
  #symbols: BrokerSymbols | null = loadBrokerSymbols();
  #symbolsError: string | null = null;
  #index: { from: BrokerSymbols; index: BrokerIndex } | null = null;
  /** Held stocks looked up by ISIN; null once looked up and not found. */
  readonly #stocks = new Map<string, Fundamentals | null>();
  #refreshingSymbols = false;
  #lookingUp = false;

  constructor(config: AppConfig) {
    this.#config = config;
    this.configure(config);
  }

  /** Starts, restarts or stops the bridge to match the settings. */
  configure(config: AppConfig): void {
    const intervalChanged = config.mt5.pollSeconds !== this.#config.mt5.pollSeconds;
    this.#config = config;
    if (this.#watcher !== null && (!mt5InUse(config) || intervalChanged)) {
      this.#watcher.stop();
      this.#watcher = null;
    }
    if (!mt5InUse(config)) {
      this.#reading = null;
      return;
    }
    if (this.#watcher === null) {
      this.#watcher = new Mt5Watcher(config.mt5.pollSeconds, (reading) => this.#onReading(reading));
      this.#watcher.start();
    }
  }

  stop(): void {
    this.#watcher?.stop();
    this.#watcher = null;
  }

  /** What a scan started from the dashboard can use without asking the terminal again. */
  live(): Mt5Live {
    return { reading: this.#reading, symbols: this.#symbols };
  }

  #onReading(reading: Mt5Reading): void {
    this.#reading = reading;
    if (!reading.ok) return;
    const symbols = this.#symbols;
    const server = reading.snapshot.account.server;
    if (!this.#refreshingSymbols && (symbols === null || symbols.server !== server || Date.now() - symbols.time > WEEK)) {
      void this.#refreshSymbols();
    }
    const unknown = reading.snapshot.positions.flatMap((p) => (p.isin !== null && !this.#stocks.has(p.isin) ? [p.isin] : []));
    if (unknown.length > 0 && !this.#lookingUp) void this.#lookUp(unknown);
  }

  async #refreshSymbols(): Promise<void> {
    this.#refreshingSymbols = true;
    try {
      const list = parseSymbols(await runBridge("symbols", 120_000));
      writeJsonAtomic(paths.mt5Symbols, list);
      this.#symbols = list;
      this.#symbolsError = null;
    } catch (error) {
      this.#symbolsError = error instanceof Error ? error.message : String(error);
    } finally {
      this.#refreshingSymbols = false;
    }
  }

  async #lookUp(isins: string[]): Promise<void> {
    this.#lookingUp = true;
    const provider = new TradingViewProvider();
    try {
      const found = await provider.fundamentalsByIsin(isins);
      for (const isin of isins) this.#stocks.set(isin, found.find((f) => f.isin === isin) ?? null);
    } catch {
      // Tried again with the next reading.
    } finally {
      this.#lookingUp = false;
      await provider.close();
    }
  }

  #brokerIndex(server: string): BrokerIndex | null {
    const symbols = this.#symbols;
    if (symbols === null || symbols.server !== server) return null;
    if (this.#index?.from !== symbols) this.#index = { from: symbols, index: brokerIndex(symbols) };
    return this.#index.index;
  }

  /** The dashboard's view of the account; null while MT5 is switched off. */
  view(scan: ScanResult | null): unknown {
    const config = this.#config;
    if (!mt5InUse(config)) return null;
    const reading = this.#reading;
    if (reading === null) return { status: "starting" };
    if (!reading.ok) return { status: "error", error: reading.error, time: reading.time };
    const snapshot = reading.snapshot;
    const index = this.#brokerIndex(snapshot.account.server);
    const looked = [...this.#stocks.values()].filter((f): f is Fundamentals => f !== null);
    const known = [...(scan?.candidates.map((c) => c.fundamentals) ?? []), ...looked];
    const holdings = identifyHoldings(snapshot, known, index);
    const contexts = new Map(scan === null ? [] : scan.candidates.map((c) => [c.fundamentals.symbol, contextOf(c, scan.asOfDate)] as const));
    const staleAfter = config.mt5.pollSeconds * 3000 + 5000;
    return {
      status: Date.now() - snapshot.time > staleAfter ? "stale" : "live",
      view: accountView(snapshot, holdings, (ticker) => contexts.get(ticker) ?? null, config, Date.now()),
      broker:
        index === null
          ? null
          : {
              server: index.server,
              company: index.company,
              shares: index.byIsin.size,
              typicalFinancingPct: median([...index.byIsin.values()].flatMap((s) => (s.financingPctPerYear === null ? [] : [s.financingPctPerYear]))),
            },
      brokerError: this.#symbolsError,
    };
  }
}
