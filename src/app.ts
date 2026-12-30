/**
 * Application flows shared by the command line and the dashboard server.
 */

import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";

import { type AppConfig, configFor, type Strategy } from "./config.ts";
import {
  type BrokerSymbols,
  mt5InUse,
  type Mt5Reading,
  type Mt5Snapshot,
  parseReading,
  parseSymbols,
  runBridge,
  symbolList,
} from "./data/mt5.ts";
import type { Bar } from "./core/indicators.ts";
import { AI_TITLES, aiList, aiOf } from "./data/ai.ts";
import type { JevClient } from "./data/jev.ts";
import type { MarketDataProvider } from "./data/types.ts";
import { type BrokerIndex, brokerIndex } from "./engine/broker.ts";
import type { PortfolioState } from "./engine/decision.ts";
import type { DeepAnalysis, DeepAnalysisInput } from "./engine/deep-analysis.ts";
import { selectHeadlines } from "./engine/headlines.ts";
import { ARTICLE_QUESTIONS_VERSION, type ArticleCheck, newsOutcome } from "./engine/jev.ts";
import {
  addScanObservations,
  awaitingPrices,
  emptyFollowUp,
  fillReturns,
  type FollowUpFile,
  type FollowUpObservation,
  isCurrentFollowUp,
} from "./journal/followup.ts";
import {
  advancePosition,
  addSignal,
  emptyJournal,
  type Journal,
  withoutPendingFrom,
} from "./journal/journal.ts";
import { type AiClient, type Answers, askEach } from "./pipeline/ask-ais.ts";
import { checkSources } from "./pipeline/check-sources.ts";
import { findCandidate, type SavedReview, tagJournalWithReview, withSavedReviews } from "./pipeline/review.ts";
import { mapLimit, newYorkDate, runScan, SCAN_VERSION, type ScanAccount, type ScanResult } from "./pipeline/scan.ts";
import { identifyHoldings, mt5PortfolioState, usdRate } from "./portfolio/mt5.ts";
import {
  confirmBuy,
  confirmSell,
  emptyPortfolio,
  markPositions,
  type Portfolio,
  realPortfolioState,
  removeOpenPosition,
} from "./portfolio/portfolio.ts";
import type { Clients } from "./settings.ts";
import { paths, readJson, strategyPaths, writeJsonAtomic } from "./store/files.ts";

const DAY = 86_400_000;

/** A strategy's paper record: each list builds its own track record. */
export function loadJournal(config: AppConfig, strategy: Strategy = "momentum"): Journal {
  return readJson<Journal>(strategyPaths(strategy).journal, emptyJournal(configFor(config, strategy).risk.equity));
}

/**
 * One account's confirmed positions: each tab is its own account. The account size
 * always comes from settings, so editing it there takes effect at once.
 */
export function loadPortfolio(config: AppConfig, strategy: Strategy = "momentum"): Portfolio {
  const equity = configFor(config, strategy).risk.equity;
  return { ...readJson<Portfolio>(strategyPaths(strategy).portfolio, emptyPortfolio(equity)), startingEquity: equity };
}

function savePortfolio(portfolio: Portfolio, strategy: Strategy): Portfolio {
  writeJsonAtomic(strategyPaths(strategy).portfolio, portfolio);
  return portfolio;
}

/**
 * Updates the latest price of every confirmed open position in one account.
 *
 * Prices are fetched first and the file is read, changed and written with no
 * await in between, so a purchase recorded while the request was in flight is
 * never overwritten.
 */
export async function refreshPortfolioPrices(config: AppConfig, provider: MarketDataProvider, strategy: Strategy = "momentum"): Promise<void> {
  const open = loadPortfolio(config, strategy).positions.filter((p) => p.status === "open");
  if (open.length === 0) return;
  const quotes = await provider.fundamentals([...new Set(open.map((p) => p.providerSymbol))]);
  const prices = new Map<string, number>();
  for (const q of quotes) if (q.price !== null) prices.set(q.symbol, q.price);
  savePortfolio(markPositions(loadPortfolio(config, strategy), prices, Date.now()), strategy);
}

export interface PurchaseRequest {
  symbol: string;
  shares: number;
  entryPrice: number;
  /** Defaults to the plan from the latest scan. */
  stop?: number;
  target?: number;
}

/**
 * Records a purchase the owner made in one tab's account, using that tab's latest
 * scan for the stock's details and plan.
 */
export function recordPurchase(config: AppConfig, request: PurchaseRequest, strategy: Strategy = "momentum", now: number = Date.now()): Portfolio {
  const scan = readJson<ScanResult | null>(strategyPaths(strategy).latestScan, null);
  if (scan === null) throw new Error("No scan yet; run a scan first");
  const candidate = findCandidate(scan, request.symbol);
  const plan = candidate.scanDecision.plan;
  const stop = request.stop ?? plan?.stop;
  const target = request.target ?? plan?.target1;
  if (stop === undefined || target === undefined) {
    throw new Error(`${candidate.fundamentals.symbol} has no plan in the latest scan; enter a stop and a target`);
  }
  const updated = confirmBuy(loadPortfolio(config, strategy), {
    symbol: candidate.fundamentals.symbol,
    providerSymbol: candidate.fundamentals.providerSymbol,
    industry: candidate.fundamentals.industry,
    sector: candidate.fundamentals.sector,
    shares: request.shares,
    entryPrice: request.entryPrice,
    entryDate: newYorkDate(now),
    stop,
    target,
  });
  return savePortfolio(updated, strategy);
}

export function recordSale(config: AppConfig, id: string, exitPrice: number, strategy: Strategy = "momentum", now: number = Date.now()): Portfolio {
  return savePortfolio(confirmSell(loadPortfolio(config, strategy), id, exitPrice, newYorkDate(now)), strategy);
}

export function removePurchase(config: AppConfig, id: string, strategy: Strategy = "momentum"): Portfolio {
  return savePortfolio(removeOpenPosition(loadPortfolio(config, strategy), id), strategy);
}

/** Advances every pending and open paper position with fresh daily bars. */
export async function refreshJournal(
  journal: Journal,
  provider: MarketDataProvider,
  config: AppConfig,
  log: (message: string) => void,
  now: number = Date.now(),
): Promise<{ journal: Journal; errors: string[] }> {
  const errors: string[] = [];
  const positions = [];
  for (const position of journal.positions) {
    if (position.status !== "pending" && position.status !== "open") {
      positions.push(position);
      continue;
    }
    // Calendar days overstate trading days, so this always covers the whole span.
    const needed = Math.min(1000, Math.ceil((now - position.signalTime) / DAY) + 10);
    try {
      const bars = await provider.history(position.providerSymbol, needed);
      positions.push(advancePosition(position, bars, config));
    } catch (error) {
      errors.push(`${position.symbol}: ${error instanceof Error ? error.message : String(error)}`);
      positions.push(position);
    }
  }
  const updated = { ...journal, positions };
  const changed = updated.positions.filter((p, i) => p.status !== journal.positions[i]?.status).length;
  if (changed > 0) log(`Journal: ${changed} position(s) changed status`);
  return { journal: updated, errors };
}

const DATED_SCAN = /^\d{4}-\d{2}-\d{2}\.json$/;
const STRATEGIES: readonly Strategy[] = ["momentum", "dip"];

/** Built from the saved scans while the follow-up file does not exist, so the dashboard need not read them all on every poll. */
let followUpFromScans: FollowUpFile | null = null;

function observationsFromSavedScans(strategy: Strategy): FollowUpObservation[] {
  const dir = strategyPaths(strategy).scanDir;
  if (!existsSync(dir)) return [];
  let observations: FollowUpObservation[] = [];
  for (const name of readdirSync(dir).filter((n) => DATED_SCAN.test(n)).sort()) {
    const scan = readJson<ScanResult | null>(join(dir, name), null);
    if (scan !== null) observations = addScanObservations(observations, scan);
  }
  return observations;
}

/**
 * Every stock Jev's news check read, with how it moved afterwards. Until a file of the
 * current version is saved, it is built from every saved dated scan of both lists.
 */
export function loadFollowUp(): FollowUpFile {
  const saved = readJson<FollowUpFile | null>(paths.jevFollowUp, null);
  if (isCurrentFollowUp(saved)) return saved;
  followUpFromScans ??= {
    ...emptyFollowUp(),
    lists: { momentum: observationsFromSavedScans("momentum"), dip: observationsFromSavedScans("dip") },
  };
  return followUpFromScans;
}

function saveFollowUp(file: FollowUpFile): void {
  writeJsonAtomic(paths.jevFollowUp, file);
  followUpFromScans = null;
}

const filledResults = (o: FollowUpObservation): number => o.stockReturn.filter((x) => x !== null).length;

/**
 * Prices the follow-up of every stock old enough to have a first result: each
 * stock's history is fetched once, for both lists. A stock whose history cannot be
 * fetched is left for the next update, not written off.
 */
export async function refreshFollowUp(
  provider: MarketDataProvider,
  config: AppConfig,
  log: (message: string) => void,
  now: number = Date.now(),
): Promise<void> {
  const before = loadFollowUp();
  const due = STRATEGIES.flatMap((strategy) => awaitingPrices(before.lists[strategy], now));
  if (due.length === 0) return;
  const earliest = new Map<string, number>();
  for (const o of due) earliest.set(o.providerSymbol, Math.min(earliest.get(o.providerSymbol) ?? o.signalTime, o.signalTime));
  const barsFor = (since: number): number => Math.min(1000, Math.ceil((now - since) / DAY) + 10);

  const histories = new Map<string, Bar[]>();
  await mapLimit([...earliest], 8, async ([providerSymbol, since]) => {
    try {
      histories.set(providerSymbol, await provider.history(providerSymbol, barsFor(since)));
    } catch (error) {
      log(`Could not follow ${providerSymbol}: ${error instanceof Error ? error.message : String(error)}`);
    }
  });
  let market: Bar[];
  try {
    market = await provider.history(config.regime.symbol, barsFor(Math.min(...earliest.values())));
  } catch (error) {
    log(`Could not follow Jev's warnings: the market's prices failed (${error instanceof Error ? error.message : String(error)})`);
    return;
  }

  // Read again now that nothing is awaited: a scan saved while prices were loading is kept.
  const latest = loadFollowUp();
  const lists = { ...latest.lists };
  let filled = 0;
  for (const strategy of STRATEGIES) {
    // Only observations the fetched history reaches back to: it starts at the oldest one that was due.
    const open = new Set(awaitingPrices(latest.lists[strategy], now).map((o) => o.id));
    lists[strategy] = latest.lists[strategy].map((o) => {
      const bars = histories.get(o.providerSymbol);
      if (bars === undefined || !open.has(o.id)) return o;
      const updated = fillReturns(o, bars, market);
      filled += filledResults(updated) - filledResults(o);
      return updated;
    });
  }
  saveFollowUp({ ...latest, lists });
  log(`Jev follow-up: ${filled} new result(s) filled in`);
}

/** Records every "ready" decision of a scan as a pending paper trade. */
export function recordReadySignals(journal: Journal, scan: ScanResult): Journal {
  let next = journal;
  for (const c of scan.candidates) {
    const plan = c.decision.plan;
    if (c.decision.status !== "ready" || plan === null) continue;
    next = addSignal(next, {
      symbol: c.fundamentals.symbol,
      providerSymbol: c.fundamentals.providerSymbol,
      industry: c.fundamentals.industry,
      sector: c.fundamentals.sector,
      signalTime: c.technical.snapshot.time,
      plannedEntry: plan.entry,
      maxEntry: plan.maxEntry,
      stop: plan.stop,
      target: plan.target1,
      shares: plan.shares,
      context: {
        scanDate: scan.asOfDate,
        score: c.technical.score,
        setup: c.technical.setup.type,
        jevNews: newsOutcome(c.jev),
        // Reviews come after the scan and are added then; see tagJournalWithReview.
        deepVerdict: null,
        deepConviction: null,
      },
    });
  }
  return next;
}

/** What the server already knows from its running MT5 bridge, so a scan need not ask again. */
export interface Mt5Live {
  reading: Mt5Reading | null;
  symbols: BrokerSymbols | null;
}

interface ArticleCacheFile {
  version: string;
  checks: ArticleCheck[];
}

/** Jev's saved article answers; empty when they were given to different questions. */
export function loadArticleCache(): Map<string, ArticleCheck> {
  const file = readJson<ArticleCacheFile | null>(paths.jevArticles, null);
  if (file === null || file.version !== ARTICLE_QUESTIONS_VERSION || !Array.isArray(file.checks)) return new Map();
  return new Map(file.checks.map((c) => [c.id, c]));
}

/**
 * Keeps only answers for articles still inside the longer of the two lists' news
 * windows, so the file never grows without bound and neither list pays twice.
 */
export function saveArticleCache(cache: ReadonlyMap<string, ArticleCheck>, config: AppConfig, now: number): void {
  const since = now - (Math.max(config.news.lookbackDays, config.dip.newsLookbackDays) + 2) * DAY;
  const checks = [...cache.values()].filter((c) => c.published >= since);
  writeJsonAtomic(paths.jevArticles, { version: ARTICLE_QUESTIONS_VERSION, checks } satisfies ArticleCacheFile);
}

interface ReviewFile {
  reviews: SavedReview[];
}

/** Every review made so far by either AI, oldest first. */
export function loadReviews(): SavedReview[] {
  const file = readJson<ReviewFile | null>(paths.claudeReviews, null);
  if (file !== null) return Array.isArray(file.reviews) ? file.reviews : [];
  // Before reviews were saved on their own, Claude's lived only in the latest scan.
  const scan = readJson<{ asOfDate: string; candidates: Array<{ fundamentals: { symbol: string }; deep?: DeepAnalysis | null; deepFrom?: { scanDate: string } | null }> } | null>(paths.latestScan, null);
  if (scan === null) return [];
  return scan.candidates.flatMap((c) =>
    c.deep ? [{ symbol: c.fundamentals.symbol, scanDate: c.deepFrom?.scanDate ?? scan.asOfDate, review: c.deep }] : [],
  );
}

/** Keeps reviews for good. */
function saveReviews(saved: readonly SavedReview[]): void {
  writeJsonAtomic(paths.claudeReviews, { reviews: [...loadReviews(), ...saved] } satisfies ReviewFile);
}

/** A reading older than this is taken again before a scan relies on it. */
const FRESH_READING_MS = 60_000;
/** The broker's list of shares changes rarely; it is re-read weekly or on a new server. */
const SYMBOLS_MAX_AGE_MS = 7 * DAY;

/** The saved list of the broker's shares; null when there is none or it is unreadable, so it is fetched again. */
export function loadBrokerSymbols(): BrokerSymbols | null {
  try {
    const raw = readJson<unknown>(paths.mt5Symbols, null);
    return raw === null ? null : symbolList(raw);
  } catch {
    return null;
  }
}

/**
 * The account and the broker's shares for a scan. MT5 being on but unreachable
 * stops the scan: sizing without knowing what is held could double a position.
 */
export async function mt5Context(live?: Mt5Live): Promise<{ snapshot: Mt5Snapshot; symbols: BrokerSymbols }> {
  let reading = live?.reading ?? null;
  if (reading === null || !reading.ok || Date.now() - reading.snapshot.time > FRESH_READING_MS) {
    reading = parseReading(await runBridge("once"));
  }
  if (!reading.ok) {
    throw new Error(`MT5 is switched on in Settings, but ${reading.error}. Start MetaTrader 5 and log in, or switch MT5 off.`);
  }
  const snapshot = reading.snapshot;
  let symbols = live?.symbols ?? loadBrokerSymbols();
  if (symbols === null || symbols.server !== snapshot.account.server || Date.now() - symbols.time > SYMBOLS_MAX_AGE_MS) {
    symbols = parseSymbols(await runBridge("symbols", 120_000));
    writeJsonAtomic(paths.mt5Symbols, symbols);
  }
  return { snapshot, symbols };
}

export interface DailyScanOutcome {
  scan: ScanResult;
  journal: Journal;
  journalErrors: string[];
}

/**
 * Refresh the journal, run the funnel, record new signals, attach the saved Claude
 * reviews, save everything.
 *
 * Decisions are sized against the owner's confirmed positions only. The paper
 * journal records every idea on the side and never counts as holdings. Re-running
 * the scan for a day replaces that day's unfilled paper orders.
 */
export async function runDailyScan(
  config: AppConfig,
  clients: Clients,
  provider: MarketDataProvider,
  log: (message: string) => void,
  live?: Mt5Live,
  strategy: Strategy = "momentum",
): Promise<DailyScanOutcome> {
  const files = strategyPaths(strategy);
  const refreshed = await refreshJournal(loadJournal(config, strategy), provider, config, log);
  let journal = refreshed.journal;

  let portfolio: () => PortfolioState = () => realPortfolioState(loadPortfolio(config, strategy));
  let account: ScanAccount = { source: "settings" };
  let broker: BrokerIndex | null = null;
  // MetaTrader 5 is the Momentum account; the Corrections account is always the one in Settings.
  if (mt5InUse(config) && strategy === "momentum") {
    const { snapshot, symbols } = await mt5Context(live);
    broker = brokerIndex(symbols);
    const isins = [...new Set(snapshot.positions.flatMap((p) => (p.isin === null ? [] : [p.isin])))];
    const holdings = identifyHoldings(snapshot, await provider.fundamentalsByIsin(isins), broker);
    const state = mt5PortfolioState(snapshot, holdings, config);
    portfolio = () => state;
    const a = snapshot.account;
    account = {
      source: "mt5",
      server: a.server,
      company: a.company,
      mode: a.mode,
      login: `***${String(a.login).slice(-3)}`,
      currency: a.currency,
      usdPerUnit: usdRate(snapshot),
      readAt: snapshot.time,
    };
    log(`Sizing against the MT5 ${a.mode} account at ${a.server}: ${holdings.length} position(s), ${broker.byIsin.size} shares offered`);
  }

  const articleCache = loadArticleCache();
  const fresh = await runScan(config, { provider, jev: clients.jev, portfolio, broker, account, articleCache, log }, strategy);
  saveArticleCache(articleCache, config, Date.now());

  // The paper record follows the rules' own decisions; reviews are layered on afterwards.
  if (config.journal.autoPaperTrade) journal = recordReadySignals(withoutPendingFrom(journal, fresh.asOfDate), fresh);
  // A review keeps counting for as long as the list reads news: 14 days here, a month for corrections.
  const scan = withSavedReviews(fresh, loadReviews(), configFor(config, strategy).news.lookbackDays);
  for (const c of scan.candidates) {
    for (const r of c.reviews) if (r.scanDate === scan.asOfDate) journal = tagJournalWithReview(journal, c.fundamentals.symbol, scan.asOfDate, r.review);
  }

  writeJsonAtomic(files.scan(scan.asOfDate), scan);
  writeJsonAtomic(files.latestScan, scan);
  writeJsonAtomic(files.journal, journal);
  const followUp = loadFollowUp();
  saveFollowUp({ ...followUp, lists: { ...followUp.lists, [strategy]: addScanObservations(followUp.lists[strategy], scan) } });
  return { scan, journal, journalErrors: refreshed.errors };
}

/**
 * Has each of `ais` review one stock from a list's latest scan, on request. The
 * reviews are kept for good, shown with that list's latest scan, and recorded on
 * the stock's paper trade from the reviewed scan, if any.
 */
export async function runDeepReview(
  symbol: string,
  ais: readonly AiClient[],
  provider: MarketDataProvider,
  config: AppConfig,
  log: (message: string) => void,
  strategy: Strategy = "momentum",
  jev: JevClient | null = null,
): Promise<Answers<DeepAnalysis>> {
  const files = strategyPaths(strategy);
  const rules = configFor(config, strategy);
  const scan = readJson<ScanResult | null>(files.latestScan, null);
  if (scan === null) throw new Error("No scan yet; run a scan first");
  if (scan.version !== SCAN_VERSION) throw new Error("The latest scan was made by an older version of the app; run a new scan first");
  const candidate = findCandidate(scan, symbol);
  const { providerSymbol } = candidate.fundamentals;

  // Headlines are re-read now: news since the scan is exactly what a review is for.
  let headlines = candidate.headlines ?? [];
  try {
    headlines = selectHeadlines(await provider.headlines(providerSymbol), providerSymbol, Date.now(), rules.news);
  } catch (error) {
    log(`Could not load fresh headlines (${error instanceof Error ? error.message : String(error)}); using the scan's`);
  }

  log(`${aiList(ais.map((a) => a.name))} ${ais.length === 1 ? "is" : "are"} researching ${candidate.fundamentals.symbol}`);
  const plan = candidate.scanDecision.plan;
  const question: DeepAnalysisInput = {
    technical: candidate.technical,
    fundamentals: candidate.fundamentals,
    decision: { status: candidate.scanDecision.status, reasons: candidate.scanDecision.reasons },
    plan:
      plan === null
        ? null
        : {
            entry: plan.entry,
            maxEntry: plan.maxEntry,
            stop: plan.stop,
            stopBasis: plan.stopBasis,
            target1: plan.target1,
            target2: plan.target2,
            rewardToRisk1: plan.rewardToRisk1,
          },
    market: { symbol: scan.market.symbol, regime: scan.market.regime, pctFromSma: scan.market.pctFromSma, smaPeriod: scan.market.smaPeriod },
    headlines,
    dataAsOfDate: scan.asOfDate,
    reviewDate: newYorkDate(Date.now()),
  };
  const result = await askEach(ais, async (ai): Promise<DeepAnalysis> => {
    const review = await ai.stocks.analyze(question);
    try {
      return await checkSources(review, {
        company: candidate.fundamentals.name ?? candidate.fundamentals.symbol,
        headlines,
        provider,
        jev,
        config,
        log,
      });
    } catch (error) {
      // The review has used up part of the plan, so a failure here must not lose it.
      log(`Could not check the sources (${error instanceof Error ? error.message : String(error)}); the review is kept as it is`);
      return review;
    }
  });

  // Saved on their own first: they cannot be had again for free, and a scan may replace the scan file at any moment.
  saveReviews(result.answers.map((review) => ({ symbol: candidate.fundamentals.symbol, scanDate: scan.asOfDate, review, strategy })));

  // Re-read before writing: the scan file is the source of truth, not the copy
  // loaded a minute ago before the model call.
  const latest = readJson<ScanResult | null>(files.latestScan, null);
  if (latest !== null && latest.version === SCAN_VERSION) {
    if (latest.generatedAt !== scan.generatedAt) log("A new scan finished during the news check; the result is kept and shown with it");
    const updated = withSavedReviews(latest, loadReviews(), rules.news.lookbackDays);
    writeJsonAtomic(files.scan(updated.asOfDate), updated);
    writeJsonAtomic(files.latestScan, updated);
  }
  writeJsonAtomic(
    files.journal,
    result.answers.reduce((journal, review) => tagJournalWithReview(journal, candidate.fundamentals.symbol, scan.asOfDate, review), loadJournal(config, strategy)),
  );

  for (const review of result.answers) log(`${candidate.fundamentals.symbol}, ${AI_TITLES[aiOf(review)]}: ${review.verdict.replace("_", " ")}`);
  for (const f of result.failed) log(`${AI_TITLES[f.ai]} gave no answer: ${f.message}`);
  return result;
}
