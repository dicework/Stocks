/**
 * The daily scan: the whole funnel, from market screen to decisions.
 *
 *   screen (TradingView)          ~350 liquid names already above their averages
 *   fundamental gates             growth estimates, earnings timing
 *   price history + technicals    deterministic score, setup, technical gates
 *   news check                    recent headlines of ~40 candidates (buyable setups first), read by Jev
 *   decisions                     ready / watch / avoid, sized jointly
 *
 * Claude's news review is not part of the scan. It runs on demand, one stock at
 * a time, from the dashboard (see app.ts runDeepReview).
 *
 * Failures are contained per symbol and per stage and reported in the result; a
 * single bad ticker never sinks the scan. Only a failed market screen is fatal.
 */

import { type AppConfig, configFor, scanSettingsKey, type Strategy, validateConfig } from "../config.ts";
import { type Bar, sma, valueAt } from "../core/indicators.ts";
import type { JevClient } from "../data/jev.ts";
import type { BrokerSymbol } from "../data/mt5.ts";
import type { Fundamentals, Headline, MarketDataProvider } from "../data/types.ts";
import type { DeepAnalysis } from "../engine/deep-analysis.ts";
import { decide, type Decision, type MarketRegime, type PortfolioState, withPosition } from "../engine/decision.ts";
import { type BrokerIndex, brokerSymbolFor } from "../engine/broker.ts";
import { brokerGate, type FilterResult, fundamentalGates, summarizeGates, technicalGates } from "../engine/filters.ts";
import { selectHeadlines } from "../engine/headlines.ts";
import { analyzeDip } from "../engine/dip.ts";
import { type ArticleCheck, assessWithJev, checkArticle, type JevAssessment } from "../engine/jev.ts";
import { analyzeTechnical, type SetupType, type TechnicalResult } from "../engine/technical.ts";

export interface Candidate {
  fundamentals: Fundamentals;
  /** How the connected broker lists the stock; null without MT5 or when it is not offered. */
  broker: BrokerSymbol | null;
  technical: TechnicalResult;
  filters: FilterResult;
  /** Recent headlines about the stock; null when it was not among those news-checked. */
  headlines: Headline[] | null;
  jev: JevAssessment | null;
  /** The newest review of this stock by each AI that made one, in the order of AI_NAMES. */
  reviews: CandidateReview[];
  /** The decision the scan made, before any review; reviews are applied to this. */
  scanDecision: Decision;
  /** What the dashboard shows: the scan decision with any review layered on. */
  decision: Decision;
}

/** A review shown with a scan: made for it, or carried over from an earlier one. */
export interface CandidateReview {
  review: DeepAnalysis;
  /** The trading day of the scan it reviewed. */
  scanDate: string;
  /** Whether it still shapes the decision. */
  counts: boolean;
}

export interface StageError {
  symbol: string;
  stage: "history" | "technical" | "news" | "jev";
  message: string;
}

export interface MarketState {
  symbol: string;
  close: number;
  sma: number;
  smaPeriod: number;
  pctFromSma: number;
  regime: MarketRegime;
}

/**
 * Bumped whenever a saved scan's shape changes in a way readers depend on.
 * 2: snapshots carry their lookbacks; candidates carry headlines and the news check.
 */
export const SCAN_VERSION = 3;

/** Where the account size and positions behind the decisions came from. */
export type ScanAccount =
  | { source: "settings" }
  | {
      source: "mt5";
      server: string;
      company: string;
      mode: string;
      /** Last three digits only. */
      login: string;
      currency: string;
      usdPerUnit: number;
      readAt: number;
    };

export interface ScanResult {
  version: typeof SCAN_VERSION;
  /** Which list this is. Scans saved before there were two carry none and are momentum scans. */
  strategy: Strategy;
  /** Fingerprint of the settings that shaped this list (config.ts scanSettingsKey); older scans carry none. */
  settingsKey?: string;
  /** When the scan began and read its settings; anything saved later is not in it. */
  startedAt: number;
  generatedAt: number;
  /** Time of the last completed daily bar the scan used. */
  asOfTime: number;
  /** That bar's date on the New York calendar, YYYY-MM-DD. */
  asOfDate: string;
  market: MarketState;
  funnel: {
    screened: number;
    passedFundamentals: number;
    analyzed: number;
    passedTechnical: number;
    sentToJev: number;
    ready: number;
    watch: number;
    avoid: number;
  };
  candidates: Candidate[];
  /** Names that failed the fundamental gates, with the reasons, for "why not X?". */
  rejected: Array<{ symbol: string; name: string | null; failures: string[] }>;
  errors: StageError[];
  usage: { jevInputTokens: number };
  portfolioBefore: { equity: number; heatPct: number; openPositions: number };
  account: ScanAccount;
  jevEnabled: boolean;
}

export interface ScanDependencies {
  provider: MarketDataProvider;
  jev: JevClient | null;
  /**
   * Portfolio to size against, given the scan's as-of date (YYYY-MM-DD, New York).
   * A function because the date is only known once market data has loaded.
   */
  portfolio: (asOfDate: string) => PortfolioState;
  /** The connected broker's shares; when given, only those can be bought. */
  broker?: BrokerIndex | null;
  /**
   * Jev's answers for articles it has already read, by story id. The scan adds
   * what it reads, so the caller can keep them for the next scan.
   */
  articleCache?: Map<string, ArticleCheck>;
  account?: ScanAccount;
  now?: () => number;
  log?: (message: string) => void;
}

/** Runs `fn` over `items` with at most `limit` in flight, preserving order. */
export async function mapLimit<T, R>(items: readonly T[], limit: number, fn: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await fn(items[index] as T, index);
    }
  });
  await Promise.all(workers);
  return results;
}

const errorMessage = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/**
 * Jev's reading of each headline's full article, reused from `cache` when an
 * earlier scan already read it. An article that cannot be fetched or read is left
 * out: its title is still checked with the others.
 */
async function readArticles(
  jev: JevClient,
  provider: MarketDataProvider,
  fundamentals: Fundamentals,
  headlines: readonly Headline[],
  maxChars: number,
  cache: Map<string, ArticleCheck>,
): Promise<{ checks: ArticleCheck[]; inputTokens: number; failures: string[] }> {
  let inputTokens = 0;
  const failures: string[] = [];
  const checks = await mapLimit(headlines, 3, async (h): Promise<ArticleCheck | null> => {
    if (h.id === null) return null;
    const cached = cache.get(h.id);
    if (cached !== undefined) return cached;
    try {
      const text = await provider.articleText(h);
      if (text === null) return null;
      const read = await checkArticle(jev, fundamentals, { ...h, id: h.id }, text, maxChars);
      inputTokens += read.inputTokens;
      cache.set(h.id, read.check);
      return read.check;
    } catch (error) {
      failures.push(errorMessage(error));
      return null;
    }
  });
  return { checks: checks.filter((c): c is ArticleCheck => c !== null), inputTokens, failures };
}

const NY_DATE = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" });

export function newYorkDate(ms: number): string {
  return NY_DATE.format(ms);
}

export function marketState(symbol: string, bars: readonly Bar[], smaPeriod: number): MarketState {
  const closes = bars.map((b) => b.close);
  const last = bars.length - 1;
  const level = valueAt(sma(closes, smaPeriod), last);
  const close = closes[last];
  if (level === null || close === undefined) {
    throw new Error(`Not enough ${symbol} history for a ${smaPeriod}-day market regime (${bars.length} bars)`);
  }
  return {
    symbol,
    close,
    sma: level,
    smaPeriod,
    pctFromSma: ((close - level) / level) * 100,
    regime: close >= level ? "healthy" : "defensive",
  };
}

// decide() can only put these on Watch, so the news check goes first to the stocks that could be bought today, which fail closed without it.
const WAITING_SETUPS: ReadonlySet<SetupType> = new Set(["continuation", "correcting"]);

const STATUS_ORDER = { ready: 0, watch: 1, avoid: 2 } as const;

/** Ready first, then watch, then avoid; best ranked first within each. */
export function orderCandidates(candidates: Candidate[]): Candidate[] {
  return [...candidates].sort(
    (a, b) =>
      STATUS_ORDER[a.decision.status] - STATUS_ORDER[b.decision.status] || b.decision.rankScore - a.decision.rankScore,
  );
}

export function statusCounts(candidates: readonly Candidate[]): { ready: number; watch: number; avoid: number } {
  const count = (status: keyof typeof STATUS_ORDER): number => candidates.filter((c) => c.decision.status === status).length;
  return { ready: count("ready"), watch: count("watch"), avoid: count("avoid") };
}

export async function runScan(settings: AppConfig, deps: ScanDependencies, strategy: Strategy = "momentum"): Promise<ScanResult> {
  validateConfig(settings);
  // The rules this list screens, gates, reads news and decides with.
  const config = configFor(settings, strategy);
  const now = deps.now ?? Date.now;
  const startedAt = now();
  const log = deps.log ?? (() => {});
  const errors: StageError[] = [];

  // --- Market regime and benchmark.
  log(`Loading market regime (${config.regime.symbol})`);
  const regimeBars = await deps.provider.history(config.regime.symbol, config.historyBars);
  const market = marketState(config.regime.symbol, regimeBars, config.regime.smaPeriod);
  const benchmarkBars =
    config.technical.benchmark === config.regime.symbol
      ? regimeBars
      : await deps.provider.history(config.technical.benchmark, config.historyBars);
  const lastBar = regimeBars[regimeBars.length - 1] as Bar;
  const asOfDate = newYorkDate(lastBar.time);
  const portfolio = deps.portfolio(asOfDate);

  // --- Screen and fundamental gates.
  log("Screening the US market");
  const screened = await deps.provider.screen({
    minPrice: config.hardFilters.minPrice,
    minAvgVolume: config.hardFilters.minAvgVolume,
    minMarketCap: config.hardFilters.minMarketCap,
    requireAboveSma: config.hardFilters.requireAboveSma,
    limit: 1000,
  });

  const rejected: ScanResult["rejected"] = [];
  const survivors: Array<{ fundamentals: Fundamentals; gates: ReturnType<typeof fundamentalGates> }> = [];
  const broker = deps.broker ?? null;
  for (const f of screened) {
    const gates = [...fundamentalGates(f, config.hardFilters, now()), ...(broker === null ? [] : [brokerGate(f, broker)])];
    const summary = summarizeGates(gates);
    if (summary.passed) survivors.push({ fundamentals: f, gates });
    else rejected.push({ symbol: f.symbol, name: f.name, failures: summary.failures });
  }
  log(`${screened.length} screened, ${survivors.length} pass the fundamental gates`);

  // --- Price history and technicals.
  const analyzed = await mapLimit(survivors, 8, async ({ fundamentals, gates }) => {
    try {
      const bars = await deps.provider.history(fundamentals.providerSymbol, config.historyBars);
      const technical =
        strategy === "dip"
          ? analyzeDip(fundamentals.symbol, bars, benchmarkBars, config.technical, config.dip)
          : analyzeTechnical(fundamentals.symbol, bars, benchmarkBars, config.technical);
      if (technical === null) {
        errors.push({ symbol: fundamentals.symbol, stage: "technical", message: `only ${bars.length} bars of history` });
        return null;
      }
      const filters = summarizeGates([...gates, ...technicalGates(technical.snapshot, config.hardFilters)]);
      return { fundamentals, technical, filters };
    } catch (error) {
      errors.push({ symbol: fundamentals.symbol, stage: "history", message: errorMessage(error) });
      return null;
    }
  });
  const withTechnicals = analyzed.filter((a): a is NonNullable<typeof a> => a !== null);

  const technicallyViable = withTechnicals
    .filter((c) => c.filters.passed && c.technical.setup.type !== "none" && c.technical.score >= config.funnel.minTechnicalScore)
    .sort((a, b) => b.technical.score - a.technical.score);
  log(`${withTechnicals.length} analysed, ${technicallyViable.length} technically viable`);

  // --- News check on the best-scoring candidates, those that could be bought today first: headlines, then Jev reads them.
  const headlineResults = new Map<string, Headline[]>();
  const jevResults = new Map<string, JevAssessment>();
  const articleCache = deps.articleCache ?? new Map<string, ArticleCheck>();
  let jevInputTokens = 0;
  const isWaiting = (c: { technical: TechnicalResult }): boolean => WAITING_SETUPS.has(c.technical.setup.type);
  const newsChecked = [...technicallyViable.filter((c) => !isWaiting(c)), ...technicallyViable.filter(isWaiting)].slice(
    0,
    config.funnel.maxToJev,
  );
  if (newsChecked.length > 0) {
    log(`Reading recent headlines for ${newsChecked.length} candidates`);
    await mapLimit(newsChecked, 8, async (c) => {
      const symbol = c.fundamentals.symbol;
      try {
        const all = await deps.provider.headlines(c.fundamentals.providerSymbol);
        headlineResults.set(symbol, selectHeadlines(all, c.fundamentals.providerSymbol, now(), config.news));
      } catch (error) {
        errors.push({ symbol, stage: "news", message: errorMessage(error) });
        return;
      }
      if (deps.jev === null) return;
      const selected = headlineResults.get(symbol) ?? [];
      try {
        let checks: ArticleCheck[] = [];
        if (config.news.readFullArticles && selected.length > 0) {
          const read = await readArticles(deps.jev, deps.provider, c.fundamentals, selected, config.news.maxArticleChars, articleCache);
          checks = read.checks;
          jevInputTokens += read.inputTokens;
          if (read.failures.length > 0) {
            errors.push({ symbol, stage: "news", message: `${read.failures.length} article(s) could not be read: ${read.failures[0]}` });
          }
        }
        const assessment = await assessWithJev(deps.jev, c.fundamentals, selected, config.funnel, checks);
        jevResults.set(symbol, assessment);
        jevInputTokens += assessment.inputTokens;
      } catch (error) {
        errors.push({ symbol, stage: "jev", message: errorMessage(error) });
      }
    });
  }
  const sentToJev = [...jevResults.values()].filter((a) => a.model !== null).length;

  // --- Final decisions, sized jointly in rank order so the ready list is affordable as a whole.
  const decided: Candidate[] = [];
  const ordered = withTechnicals
    .map((c) => ({ c, jev: jevResults.get(c.fundamentals.symbol) ?? null }))
    .sort((a, b) => b.c.technical.score - a.c.technical.score);

  let running: PortfolioState = portfolio;
  for (const { c, jev } of ordered) {
    const listed = broker === null ? null : brokerSymbolFor(c.fundamentals, broker);
    const decision = decide({ ...c, jev, broker: listed, regime: market.regime, portfolio: running, now: now() }, config);
    if (decision.status === "ready" && decision.plan !== null) {
      running = withPosition(running, {
        symbol: c.fundamentals.symbol,
        riskPct: decision.plan.riskPct,
        notional: decision.plan.positionValue,
        industry: c.fundamentals.industry,
        sector: c.fundamentals.sector,
        marginUsd: decision.plan.marginUsd,
      });
    }
    const headlines = headlineResults.get(c.fundamentals.symbol) ?? null;
    decided.push({ ...c, broker: listed, headlines, jev, reviews: [], scanDecision: decision, decision });
  }
  const candidates = orderCandidates(decided);

  return {
    version: SCAN_VERSION,
    strategy,
    settingsKey: scanSettingsKey(settings, strategy),
    startedAt,
    generatedAt: now(),
    asOfTime: lastBar.time,
    asOfDate,
    market,
    funnel: {
      screened: screened.length,
      passedFundamentals: survivors.length,
      analyzed: withTechnicals.length,
      passedTechnical: technicallyViable.length,
      sentToJev,
      ...statusCounts(candidates),
    },
    candidates,
    rejected,
    errors,
    usage: { jevInputTokens },
    portfolioBefore: {
      equity: portfolio.equity,
      heatPct: portfolio.currentHeatPct,
      openPositions: portfolio.openPositions,
    },
    account: deps.account ?? { source: "settings" },
    jevEnabled: deps.jev !== null,
  };
}
