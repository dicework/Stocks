/**
 * What the Crypto side does: the daily scan, the choices made on its page, and everything
 * the page shows. The rules live in engine/crypto-*.ts and journal/crypto-paper.ts; this
 * file loads, saves and puts them in order. No model, no orders.
 */

import { CRYPTO_BACKTEST_VERSION, type CryptoBacktest, setupOf } from "./backtest/crypto.ts";
import type { AppConfig } from "./config.ts";
import { closedBars, type CoinBar, CoinHistory, DAY_MS, dayText, lastClosedDay } from "./core/coin-history.ts";
import type { CryptoDataProvider } from "./data/types.ts";
import { type CoinPair, compareCoins } from "./engine/crypto-compare.ts";
import { type ScannerRow, scanCoins } from "./engine/crypto-scanner.ts";
import { coinAgainst, type CoinView, signalsAt, type StrategySignals } from "./engine/crypto-signals.ts";
import { bitcoinSwitch, type Market, readSettings, type Settings, settingsKey, STRATEGIES, standardSettings, type StrategyDef, strategyById, strongerThanBitcoin } from "./engine/crypto-strategies.ts";
import { historiesOf, historyProblem, selectCoins, type UniverseStep } from "./engine/crypto-universe.ts";
import { advanceCryptoPaper, CRYPTO_PAPER_VERSION, type CryptoPaper, cryptoPaperRow, emptyCryptoPaper, paperKey, paperSymbols } from "./journal/crypto-paper.ts";
import { mapLimit } from "./pipeline/scan.ts";
import { paths, readJson, writeJsonAtomic, writeTextAtomic } from "./store/files.ts";

const SCAN_VERSION = 1;
/** Enough for the longest average to settle and for 400 days of following each rule. */
const CANDLES = 1000;
/** With more coins than this missing, in percent, every ranking would be about a different market. */
const MAX_UNREAD_PCT = 10;
const MAX_FAVOURITES = 30;
const SYMBOL = /^[A-Z0-9]{1,15}$/;

export interface CoinInfo {
  symbol: string;
  name: string;
  marketCap: number | null;
  dollarVolume: number | null;
  /** Why the altcoin strategies may not buy it; null when it passes every filter. */
  refused: string | null;
}

export interface CryptoScan {
  version: number;
  /** The UTC day whose close was judged. */
  day: number;
  generatedAt: number;
  /** Which saved candles belong to it: they are renewed when a favourite is added, without a new scan. */
  candlesAt: number;
  /** The filters it was made with. */
  filters: { minMarketCap: number; minDollarVolume: number };
  steps: UniverseStep[];
  coins: CoinInfo[];
  problems: string[];
}

export interface CryptoChoices {
  strategies: Record<string, Settings>;
  /** Altcoin buys wait while the Bitcoin switch is off. */
  useSwitch: boolean;
  favourites: string[];
}

const filtersOf = (config: AppConfig): CryptoScan["filters"] => ({ minMarketCap: config.crypto.minMarketCap, minDollarVolume: config.crypto.minDollarVolume });
const errorMessage = (error: unknown): string => (error instanceof Error ? error.message : String(error));

// ------------------------------------------------------------- what is saved

export function loadCryptoScan(): CryptoScan | null {
  const scan = readJson<CryptoScan | null>(paths.cryptoScan, null);
  return scan !== null && scan.version === SCAN_VERSION ? scan : null;
}

export function readChoices(raw: unknown): CryptoChoices {
  const given = (typeof raw === "object" && raw !== null ? raw : {}) as Partial<Record<keyof CryptoChoices, unknown>>;
  const strategies = (typeof given.strategies === "object" && given.strategies !== null ? given.strategies : {}) as Record<string, unknown>;
  return {
    strategies: Object.fromEntries(STRATEGIES.map((def) => [def.id, readSettings(def, strategies[def.id])])),
    useSwitch: given.useSwitch !== false,
    favourites: Array.isArray(given.favourites) ? given.favourites.filter((s): s is string => typeof s === "string" && SYMBOL.test(s)) : ["ETH", "SOL"],
  };
}

const loadChoices = (): CryptoChoices => readChoices(readJson<unknown>(paths.cryptoChoices, null));

function loadPaper(): CryptoPaper | null {
  const paper = readJson<CryptoPaper | null>(paths.cryptoPaper, null);
  if (paper !== null && paper.version !== CRYPTO_PAPER_VERSION) throw new Error("The crypto paper record was made by another version of this app; it is left as it is");
  return paper;
}

function loadBacktest(): CryptoBacktest | null {
  const past = readJson<CryptoBacktest | null>(paths.cryptoBacktest, null);
  return past !== null && past.version === CRYPTO_BACKTEST_VERSION ? past : null;
}

/** Candles as rows of numbers: a fraction of the size of named fields, and there are about 80,000 of them. */
interface SavedCandles {
  candlesAt: number;
  coins: Record<string, number[][]>;
}

function saveCandles(candlesAt: number, coins: ReadonlyMap<string, readonly CoinBar[]>): void {
  const rows = Object.fromEntries([...coins].map(([s, bars]) => [s, bars.map((b) => [b.time / DAY_MS, b.open, b.high, b.low, b.close, b.volume, Math.round(b.dollars)])]));
  writeTextAtomic(paths.cryptoCandles, `${JSON.stringify({ candlesAt, coins: rows } satisfies SavedCandles)}\n`);
}

function loadCandles(): SavedCandles | null {
  return readJson<SavedCandles | null>(paths.cryptoCandles, null);
}

const barsOf = (rows: readonly number[][]): CoinBar[] =>
  rows.map((r) => ({ time: (r[0] as number) * DAY_MS, open: r[1] as number, high: r[2] as number, low: r[3] as number, close: r[4] as number, volume: r[5] as number, dollars: r[6] as number }));

// ------------------------------------------------------------- the daily scan

/** The newest candles of one coin, finished days only; the part before a change of units or owner is converted or left out. */
async function historyOf(provider: CryptoDataProvider, symbol: string, now: number): Promise<CoinHistory> {
  const bars = closedBars(await provider.coinCandles(symbol, symbol === "BTC" ? null : CANDLES), now);
  const newest = historiesOf(symbol, bars).at(-1);
  if (newest === undefined) throw new Error("no finished day yet");
  return newest;
}

export interface ScanInput {
  config: AppConfig;
  provider: CryptoDataProvider;
  paper: CryptoPaper | null;
  favourites: readonly string[];
  now: number;
  log: (message: string) => void;
}

/** One scan. Pure except for the provider. */
export async function scanCrypto({ config, provider, paper: saved, favourites, now, log }: ScanInput): Promise<{ scan: CryptoScan; paper: CryptoPaper; histories: Map<string, CoinHistory> }> {
  const c = config.crypto;
  const day = lastClosedDay(now);
  log("Reading the list of coins");
  const [listings, pairs, prices] = await Promise.all([provider.coinListings(c.minMarketCap), provider.usdtPairs(), provider.livePrices(null)]);
  const trading = new Map([...prices].filter(([symbol]) => pairs.get(symbol) === true).map(([symbol, p]) => [symbol, p.price]));
  if (listings.length === 0) throw new Error("the coin list came back empty");
  const universe = selectCoins(listings, trading, c);

  const inPaper = saved === null ? [] : paperSymbols(saved);
  const wanted = [...new Set(["BTC", ...universe.passing.map((x) => x.symbol), ...favourites.filter((s) => trading.has(s)), ...inPaper])];
  log(`Reading the prices of ${wanted.length} coins`);
  const histories = new Map<string, CoinHistory>();
  const problems: string[] = [];
  let unread = 0;
  await mapLimit(wanted, 8, async (symbol) => {
    try {
      histories.set(symbol, await historyOf(provider, symbol, now));
    } catch (error) {
      unread++;
      problems.push(`${symbol}: ${errorMessage(error)}`);
    }
  });
  const bitcoin = histories.get("BTC");
  if (bitcoin === undefined || bitcoin.at(day) < 0) throw new Error(`Bitcoin's close of ${dayText(day)} is not available yet; try again in a few minutes`);
  if ((unread / wanted.length) * 100 > MAX_UNREAD_PCT) throw new Error(`the prices of ${unread} of ${wanted.length} coins could not be read, so today's list would be wrong; try again in a few minutes`);

  const known = new Map(listings.map((l) => [l.symbol, l]));
  const coins = [...new Set([...universe.passing.map((x) => x.symbol), ...favourites, ...inPaper])]
    .filter((symbol) => symbol !== "BTC")
    .map((symbol): CoinInfo => {
      const l = known.get(symbol);
      const early = universe.passing.some((x) => x.symbol === symbol) ? null : (universe.refused.get(symbol) ?? "it is too small, or its size is unknown");
      return { symbol, name: l?.name ?? symbol, marketCap: l?.marketCap ?? null, dollarVolume: l?.dollarVolume ?? null, refused: early ?? historyProblem(histories.get(symbol), day, c.minHistoryDays) };
    });
  const passing = coins.filter((x) => x.refused === null).length;
  const steps = [...universe.steps, { step: "a year of sound price history", left: passing + (universe.passing.some((x) => x.symbol === "BTC") ? 1 : 0) }];

  log("Following the ten strategies");
  const market = marketFrom(bitcoin, histories, coins, c.minHistoryDays);
  const moved = advanceCryptoPaper(saved ?? emptyCryptoPaper(day), market, day, c);
  return { scan: { version: SCAN_VERSION, day, generatedAt: now, candlesAt: now, filters: filtersOf(config), steps, coins, problems: [...problems, ...moved.problems] }, paper: moved.paper, histories };
}

function marketFrom(bitcoin: CoinHistory, histories: ReadonlyMap<string, CoinHistory>, coins: readonly CoinInfo[], minDays: number): Market {
  const passing = new Set(coins.filter((c) => c.refused === null).map((c) => c.symbol));
  return {
    bitcoin,
    coins: coins.flatMap((c) => histories.get(c.symbol) ?? []),
    // For days already past this uses today's filters: the figures of those days are not known.
    eligible: (coin, day) => passing.has(coin.symbol) && coin.at(day) + 1 >= minDays,
  };
}

export async function runCryptoScan(config: AppConfig, provider: CryptoDataProvider, log: (message: string) => void): Promise<CryptoScan> {
  const { scan, paper, histories } = await scanCrypto({ config, provider, paper: loadPaper(), favourites: loadChoices().favourites, now: Date.now(), log });
  // The scan is saved last: it is what tells the page that everything else is ready.
  saveCandles(scan.candlesAt, new Map([...histories].map(([s, h]) => [s, h.bars])));
  writeJsonAtomic(paths.cryptoPaper, paper);
  writeJsonAtomic(paths.cryptoScan, scan);
  log(`${scan.steps.at(-1)?.left ?? 0} coins pass every filter`);
  for (const p of scan.problems) log(p);
  return scan;
}

/** Whether the newest finished day has not been scanned yet, `delayMinutes` after it ended. */
export function cryptoScanDue(scan: Pick<CryptoScan, "day"> | null, now: number, delayMinutes: number): boolean {
  return scan === null || scan.day < lastClosedDay(now - delayMinutes * 60_000);
}

// ------------------------------------------------------------- choices made on the page

export function chooseSettings(strategy: string, values: unknown): void {
  const def = strategyById(strategy);
  const given = (typeof values === "object" && values !== null ? values : {}) as Record<string, unknown>;
  for (const [key, value] of Object.entries(given)) {
    const setting = def.settings.find((s) => s.key === key);
    if (setting === undefined || !setting.options.some((o) => o.value === value)) throw new Error(`${def.name} has no such setting`);
  }
  const choices = loadChoices();
  choices.strategies[def.id] = readSettings(def, { ...choices.strategies[def.id], ...given });
  writeJsonAtomic(paths.cryptoChoices, choices);
}

export function chooseSwitch(on: unknown): void {
  if (typeof on !== "boolean") throw new Error("the Bitcoin switch must be on or off");
  writeJsonAtomic(paths.cryptoChoices, { ...loadChoices(), useSwitch: on });
}

/** Adds a coin to the favourites, with its candles, so it can be shown before the next scan. */
export async function addFavourite(raw: string, provider: CryptoDataProvider, config: AppConfig): Promise<void> {
  const symbol = raw.trim().toUpperCase().replace(/USDT$/, "");
  if (!SYMBOL.test(symbol)) throw new Error("Type a coin's short name, such as SOL");
  if (symbol === "BTC") throw new Error("Bitcoin is always shown at the top");
  if (loadChoices().favourites.includes(symbol)) throw new Error(`${symbol} is already a favourite`);
  if (loadChoices().favourites.length >= MAX_FAVOURITES) throw new Error(`There is room for ${MAX_FAVOURITES} favourites`);
  const scan = loadCryptoScan();
  const candles = loadCandles();
  if (scan !== null && candles !== null && candles.coins[symbol] === undefined) {
    const now = Date.now();
    let history: CoinHistory;
    try {
      history = await historyOf(provider, symbol, now);
    } catch {
      throw new Error(`Binance has no coin called ${symbol} that trades against USDT`);
    }
    const listing = (await provider.coinListings(0)).find((l) => l.symbol === symbol);
    const passes = selectCoins(listing === undefined ? [] : [listing], new Map([[symbol, history.closes.at(-1) as number]]), { ...config.crypto, maxPriceGapPct: 50 });
    const info: CoinInfo = {
      symbol,
      name: listing?.name ?? symbol,
      marketCap: listing?.marketCap ?? null,
      dollarVolume: listing?.dollarVolume ?? null,
      // A coin the scan left out stays out of today's ranking even if it would pass by now.
      refused: passes.refused.get(symbol) ?? historyProblem(history, scan.day, config.crypto.minHistoryDays) ?? "it was not part of the last scan",
    };
    // The files may have been renewed by a scan while the coin was being read.
    const [nowScan, nowCandles] = [loadCryptoScan(), loadCandles()];
    if (nowScan !== null && nowCandles !== null && nowCandles.coins[symbol] === undefined) {
      const all = new Map(Object.entries(nowCandles.coins).map(([s, rows]) => [s, barsOf(rows)]));
      all.set(symbol, history.bars.filter((b) => b.time / DAY_MS <= nowScan.day));
      const candlesAt = Date.now();
      saveCandles(candlesAt, all);
      writeJsonAtomic(paths.cryptoScan, { ...nowScan, candlesAt, coins: [...nowScan.coins.filter((x) => x.symbol !== symbol), info] });
    }
  }
  const choices = loadChoices();
  if (!choices.favourites.includes(symbol)) writeJsonAtomic(paths.cryptoChoices, { ...choices, favourites: [...choices.favourites, symbol] });
}

export function removeFavourite(symbol: string): void {
  const choices = loadChoices();
  writeJsonAtomic(paths.cryptoChoices, { ...choices, favourites: choices.favourites.filter((s) => s !== symbol) });
}

// ------------------------------------------------------------- what the page shows

interface Loaded {
  scan: CryptoScan;
  market: Market;
  scanner: ScannerRow[];
  signals: Map<string, StrategySignals>;
}

let loaded: Loaded | null = null;

/** The latest scan with its candles, read again only after a new scan; signals are kept per combination of settings. */
function current(config: AppConfig): Loaded | null {
  const scan = loadCryptoScan();
  if (scan === null) return null;
  if (loaded?.scan.candlesAt === scan.candlesAt) return loaded;
  const candles = loadCandles();
  const btc = candles?.coins.BTC;
  // Half-written or older candles would give signals for another day than the page says.
  if (candles === null || btc === undefined || candles.candlesAt !== scan.candlesAt) return null;
  const histories = new Map(Object.entries(candles.coins).filter(([, rows]) => rows.length > 0).map(([s, rows]) => [s, new CoinHistory(s, barsOf(rows))]));
  const bitcoin = histories.get("BTC") as CoinHistory;
  const market = marketFrom(bitcoin, histories, scan.coins, config.crypto.minHistoryDays);
  const passing = market.coins.filter((coin) => market.eligible(coin, scan.day));
  loaded = { scan, market, scanner: scanCoins(passing, bitcoin, scan.day, config.crypto.weights), signals: new Map() };
  return loaded;
}

function signalsOf(l: Loaded, def: StrategyDef, settings: Settings, useSwitch: boolean): StrategySignals {
  const gated = def.group === "altcoin" && useSwitch;
  const key = `${def.id}|${settingsKey(def, settings)}|${gated}`;
  let signals = l.signals.get(key);
  if (signals === undefined) {
    signals = signalsAt(def, settings, l.market, l.scan.day, gated ? bitcoinSwitch(l.market.bitcoin) : null);
    l.signals.set(key, signals);
  }
  return signals;
}

const chosen = (choices: CryptoChoices, def: StrategyDef): Settings => choices.strategies[def.id] ?? standardSettings(def);

/** Everything the Crypto page shows, except live prices and news. */
export function cryptoState(config: AppConfig): unknown {
  const choices = loadChoices();
  const l = current(config);
  const past = loadBacktest();
  const paper = loadPaper();
  const setupChanged = past !== null && JSON.stringify(past.setup) !== JSON.stringify(setupOf(config.crypto));
  const strategies = STRATEGIES.map((def) => {
    const settings = chosen(choices, def);
    const gated = def.group === "altcoin" && choices.useSwitch;
    return {
      id: def.id,
      group: def.group,
      name: def.name,
      traderName: def.traderName,
      idea: def.idea,
      settings: def.settings.map((s) => ({ ...s, value: settings[s.key] })),
      standard: settingsKey(def, settings) === settingsKey(def, standardSettings(def)),
      ...def.describe(settings),
      signals: l === null ? null : signalsOf(l, def, settings, choices.useSwitch),
      past: (gated ? past?.withSwitch : past?.results)?.[def.id]?.[settingsKey(def, settings)] ?? null,
      paper: l === null || paper === null ? null : cryptoPaperRow(paper, paperKey(def.id, gated), l.market.bitcoin),
    };
  });
  const names = l === null ? {} : Object.fromEntries(l.scan.coins.map((c) => [c.symbol, c.name]));
  return {
    scan: l === null ? null : { day: dayText(l.scan.day), generatedAt: l.scan.generatedAt, candlesAt: l.scan.candlesAt, steps: l.scan.steps, problems: l.scan.problems, due: cryptoScanDue(l.scan, Date.now(), config.crypto.scanDelayMinutes), filtersChanged: JSON.stringify(l.scan.filters) !== JSON.stringify(filtersOf(config)) },
    names,
    comparable: l === null ? [] : comparableCoins(l).map((c) => c.symbol).sort(),
    useSwitch: choices.useSwitch,
    switchOn: l === null ? null : bitcoinSwitch(l.market.bitcoin)(l.scan.day),
    bitcoin: l === null ? null : bitcoinFacts(l),
    strategies,
    scanner: l?.scanner ?? [],
    favourites: choices.favourites.map((symbol) => favourite(symbol, l, choices)),
    past: past === null ? null : { from: past.from, recentFrom: past.recentFrom, to: past.to, ranAt: past.ranAt, coins: past.coins, gone: past.gone, setup: past.setup, hold: past.hold, setupChanged },
    paperSince: paper === null ? null : dayText(paper.startedDay),
    settings: { liveSeconds: config.crypto.liveSeconds, autoScan: config.crypto.autoScan, maxCoins: config.crypto.maxCoins },
  };
}

function bitcoinFacts(l: Loaded): unknown {
  const { bitcoin } = l.market;
  const i = bitcoin.at(l.scan.day);
  const close = bitcoin.closes[i] as number;
  const average = bitcoin.sma(200)[i] ?? null;
  return { close, sma200: average, fromSma200Pct: average === null ? null : (close / average - 1) * 100 };
}

function favourite(symbol: string, l: Loaded | null, choices: CryptoChoices): unknown {
  const coin = l?.market.coins.find((c) => c.symbol === symbol);
  const info = l?.scan.coins.find((c) => c.symbol === symbol);
  if (l === null || coin === undefined || coin.at(l.scan.day) < 0) return { symbol, name: info?.name ?? symbol, close: null, refused: info?.refused ?? null, signals: [], strongerThanBtc: null };
  const signals = STRATEGIES.filter((d) => d.group === "altcoin").flatMap((def) => {
    const s = signalsOf(l, def, chosen(choices, def), choices.useSwitch).coins.find((x) => x.symbol === symbol);
    return s === undefined ? [] : [{ strategy: def.id, state: s.state }];
  });
  return { symbol, name: info?.name ?? symbol, close: coin.closes[coin.at(l.scan.day)], refused: info?.refused ?? null, signals, strongerThanBtc: strongerThanBitcoin(coin, l.market.bitcoin, l.scan.day) };
}

/** One coin against every strategy that could hold it; null when the last scan has no candles for it. */
export function cryptoCoin(config: AppConfig, symbol: string): unknown {
  const l = current(config);
  if (l === null) return null;
  const choices = loadChoices();
  const isBitcoin = symbol === "BTC";
  const coin = isBitcoin ? l.market.bitcoin : l.market.coins.find((c) => c.symbol === symbol);
  if (coin === undefined || coin.at(l.scan.day) < 0) return null;
  const info = l.scan.coins.find((c) => c.symbol === symbol);
  const views: (CoinView & { name: string })[] = STRATEGIES.filter((d) => (d.group === "bitcoin") === isBitcoin).map((def) => {
    const settings = chosen(choices, def);
    return { ...coinAgainst(def, settings, l.market, l.scan.day, coin, signalsOf(l, def, settings, choices.useSwitch)), name: def.name };
  });
  return {
    symbol,
    name: isBitcoin ? "Bitcoin" : (info?.name ?? symbol),
    day: dayText(l.scan.day),
    close: coin.closes[coin.at(l.scan.day)],
    marketCap: info?.marketCap ?? null,
    dollarVolume: info?.dollarVolume ?? null,
    refused: info?.refused ?? null,
    favourite: choices.favourites.includes(symbol),
    scanner: l.scanner.find((r) => r.symbol === symbol) ?? null,
    strategies: views,
  };
}

const comparableCoins = (l: Loaded): CoinHistory[] => [l.market.bitcoin, ...l.market.coins].filter((c) => c.at(l.scan.day) >= 0);

/** Two coins of the last scan against each other; null when it has no close for one of them. */
export function cryptoPair(config: AppConfig, first: string, second: string): (Omit<CoinPair, "day" | "points"> & Record<string, unknown>) | null {
  const l = current(config);
  if (l === null || first === second) return null;
  const [a, b] = [first, second].map((symbol) => comparableCoins(l).find((c) => c.symbol === symbol));
  if (a === undefined || b === undefined) return null;
  const costOf = (symbol: string): number => (symbol === "BTC" ? config.crypto.bitcoinCostPct : config.crypto.altcoinCostPct);
  const pair = compareCoins(a, b, l.scan.day, { firstCostPct: costOf(first), secondCostPct: costOf(second), unusualPct: config.crypto.pairUnusualPct });
  if (pair === null) return null;
  const { day, points, ...rest } = pair;
  // Rows of numbers instead of named fields: there can be a thousand.
  return { ...rest, first, second, day: dayText(day), candlesAt: l.scan.candlesAt, points: points.map((p) => [p.day, p.ratio]), costs: [costOf(first), costOf(second)] };
}

/** The coins whose live prices the page can show. */
export function cryptoSymbols(): string[] {
  const scan = loadCryptoScan();
  return [...new Set(["BTC", "ETH", ...(scan?.coins.map((c) => c.symbol) ?? []), ...loadChoices().favourites])];
}
