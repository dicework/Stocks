/**
 * The Trends tab's scan and what is concluded from it.
 *
 * The scan only gathers: each theme company's figures and prices. Everything else
 * (stages, scores, labels, plans) is worked out from that by `evaluateTrends`, a pure
 * function, so a new review or a recorded purchase changes the page at once
 * without fetching anything. Claude never runs as part of a scan.
 */

import type { AppConfig, TrendsConfig } from "../config.ts";
import { AI_NAMES, type AiName, aiOf } from "../data/ai.ts";
import type { Bar } from "../core/indicators.ts";
import { quantile } from "../core/math.ts";
import { planStop, riskPerShare, type SizingConstraint, sizePosition } from "../core/risk.ts";
import type { CloseProvider, CompanyDataProvider, CompanyFacts, MarketDataProvider } from "../data/types.ts";
import { type CompanyScore, priceFacts, type PriceFacts, scoreCompany } from "../engine/company-score.ts";
import { THEMES, type ThemeId } from "../engine/themes.ts";
import { type Stage, STAGE_NAMES, type ThemeStage, themeStage } from "../engine/theme-stage.ts";
import { exitReasons, type LabelInput, type LabelResult, labelCompany, nextReview, type TrendLabel } from "../engine/trend-label.ts";
import { combinedSignals, type CompanyReview, type SavedCompanyReview } from "../engine/trend-review.ts";
import { DRIVERS, type DriverState, driverState } from "../engine/world-rules.ts";
import { type Portfolio, realPortfolioState, type RealPosition } from "../portfolio/portfolio.ts";
import { mapLimit, type MarketState, marketState, newYorkDate } from "./scan.ts";

const DAY = 86_400_000;

export const TREND_SCAN_VERSION = 1;

export interface TrendCompany {
  /** Null for a stock the owner holds that is no longer in any theme. */
  theme: ThemeId | null;
  facts: CompanyFacts;
  price: PriceFacts | null;
}

export interface TrendScan {
  version: typeof TREND_SCAN_VERSION;
  asOfDate: string;
  generatedAt: number;
  market: MarketState;
  companies: TrendCompany[];
  /** When an open position's price first reached its stop, by position id. */
  stopHits: Record<string, string>;
  /** Open positions, by id, whose purchase price no longer fits the price history: probably a stock split. */
  splitSuspects: string[];
  /** How far oil, interest rates and the like moved. Missing on scans saved before 2026-12-27. */
  world?: DriverState[];
  /** Tickers the data source did not know, and prices that could not be read. */
  problems: string[];
}

/** Prices by provider symbol, for the paper record; not kept in the scan file. */
export type Histories = ReadonlyMap<string, readonly Bar[]>;

/** The first day after the purchase on which the price touched the stop; the day of purchase itself counts only at its close. */
export function stopHitOn(position: Pick<RealPosition, "entryDate" | "stop">, bars: readonly Bar[]): string | null {
  for (const bar of bars) {
    const date = newYorkDate(bar.time);
    if (date < position.entryDate) continue;
    if ((date === position.entryDate ? bar.close : bar.low) <= position.stop) return date;
  }
  return null;
}

/**
 * Whether the price paid fits that day's prices. The history is rewritten after a
 * stock split while the recorded price is not, and a stop must not fire on that.
 */
export function matchesHistory(position: Pick<RealPosition, "entryDate" | "entryPrice">, bars: readonly Bar[]): boolean {
  const bar = bars.find((b) => newYorkDate(b.time) === position.entryDate);
  return bar === undefined || (position.entryPrice >= bar.low / 1.4 && position.entryPrice <= bar.high * 1.4);
}

/** What the scan reads from. */
export type TrendProvider = CompanyDataProvider & Pick<MarketDataProvider, "history"> & CloseProvider;

const errorMessage = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** Reads the figures and prices of every theme company and of every stock the owner holds on this tab. */
export async function runTrendScan(
  config: AppConfig,
  deps: { provider: TrendProvider; positions: readonly RealPosition[]; now?: () => number; log?: (message: string) => void },
): Promise<{ scan: TrendScan; histories: Histories }> {
  const now = deps.now ?? Date.now;
  const log = deps.log ?? (() => undefined);
  const { provider } = deps;
  const themes = new Map<string, ThemeId | null>(THEMES.flatMap((t) => t.symbols.map((s) => [s, t.id] as const)));
  const open = deps.positions.filter((p) => p.status === "open");
  for (const p of open) if (!themes.has(p.providerSymbol)) themes.set(p.providerSymbol, null);
  const symbols = [...themes.keys()];
  const problems: string[] = [];

  log(`Reading the figures of ${symbols.length} companies in ${THEMES.length} themes`);
  const facts = await provider.companies(symbols);
  const found = new Set(facts.map((f) => f.providerSymbol));
  for (const s of symbols) if (!found.has(s)) problems.push(`${s}: the data source no longer knows this ticker`);

  // The market's prices come first: without them nothing can be judged.
  const { benchmark } = config.technical;
  const { growthIndex } = config.trends;
  const histories = new Map<string, readonly Bar[]>();
  for (const index of [benchmark, growthIndex]) histories.set(index, await provider.history(index, config.historyBars));
  const market = histories.get(benchmark) as readonly Bar[];

  log(`Reading a year and a half of prices for ${facts.length} companies`);
  await mapLimit(facts, 8, async (f) => {
    try {
      histories.set(f.providerSymbol, await provider.history(f.providerSymbol, config.historyBars));
    } catch (error) {
      problems.push(`${f.symbol}: ${errorMessage(error)}`);
    }
  });

  // Background only, so one that cannot be read is reported and left out.
  const moves = await mapLimit(DRIVERS, DRIVERS.length, async (d): Promise<DriverState | null> => {
    try {
      return driverState(d, await provider.closes(d.symbol, config.historyBars));
    } catch (error) {
      problems.push(`${d.name}: ${errorMessage(error)}`);
      return null;
    }
  });

  const companies = facts.map((f): TrendCompany => ({ theme: themes.get(f.providerSymbol) ?? null, facts: f, price: priceFacts(histories.get(f.providerSymbol) ?? [], market) }));
  const stopHits: Record<string, string> = {};
  const splitSuspects: string[] = [];
  for (const p of open) {
    const bars = histories.get(p.providerSymbol) ?? [];
    if (!matchesHistory(p, bars)) {
      splitSuspects.push(p.id);
      continue;
    }
    const hit = stopHitOn(p, bars);
    if (hit !== null) stopHits[p.id] = hit;
  }
  const state = marketState(config.regime.symbol, market, config.regime.smaPeriod);
  const lastBar = market[market.length - 1] as Bar;
  return {
    scan: { version: TREND_SCAN_VERSION, asOfDate: newYorkDate(lastBar.time), generatedAt: now(), market: state, companies, stopHits, splitSuspects, world: moves.filter((m) => m !== null), problems },
    histories,
  };
}

// --------------------------------------------------------------------------
// Conclusions
// --------------------------------------------------------------------------

/** Where the stop goes and how many shares fit the account's rules. The size is a ceiling, not a suggestion to spend it. */
export interface TrendPlan {
  entry: number;
  /** Do not buy above this; shares are sized at it, so the risk budget holds for any fill up to it. */
  maxEntry: number;
  stop: number;
  stopDistancePct: number;
  shares: number;
  positionValue: number;
  riskAmount: number;
  limitedBy: SizingConstraint;
  /** Why no shares fit, if none do. */
  rejected: string | null;
}

export interface CheckedReview {
  review: CompanyReview;
  /** Recent enough to shape the score and the label. */
  counts: boolean;
}

export interface CompanyView extends LabelResult {
  symbol: string;
  theme: ThemeId | null;
  facts: CompanyFacts;
  price: PriceFacts | null;
  score: CompanyScore;
  plan: TrendPlan | null;
  /** The newest review of each AI that made one, in the order of AI_NAMES. */
  reviews: CheckedReview[];
  /** Whether any of them still shapes the score and the label. */
  reviewCounts: boolean;
  /** Why it is time to ask for a news check again; null while the newest review still says enough. */
  askAgain: string | null;
  nextReview: { date: string; why: string };
  owned: boolean;
  /** What the rules say whether or not the owner holds it: the paper record follows this. */
  signal: { buy: boolean; exits: string[] };
  /** Everything else for a Buy is met, and the points a review can add could carry the score over the line. */
  worthAsking: boolean;
}

export interface ThemeView extends ThemeStage {
  id: ThemeId;
  name: string;
  about: string;
}

export interface TrendView {
  themes: ThemeView[];
  companies: CompanyView[];
}

/** Room left in an account: what new positions are sized against. */
export interface AccountRoom {
  equity: number;
  currentHeatPct: number;
  cashLeft: number;
}

export function accountRoom(portfolio: Portfolio): AccountRoom {
  const state = realPortfolioState(portfolio);
  return { equity: state.equity, currentHeatPct: state.currentHeatPct, cashLeft: Math.max(0, state.equity - state.openNotional) };
}

export function trendPlan(price: PriceFacts, room: AccountRoom, defensive: number, t: TrendsConfig): TrendPlan | null {
  if (price.atr === null || !(price.atr > 0) || !(room.equity > 0)) return null;
  const entry = price.close;
  const maxEntry = entry + t.maxEntryAtr * price.atr;
  const stop = planStop({ entry, atr: price.atr, side: "long", atrMultiple: t.stopAtrMultiple, minStopPct: t.minStopPct, maxStopPct: t.maxStopPct });
  const size = sizePosition({
    equity: room.equity,
    riskPerTradePct: t.riskPerTradePct * defensive,
    entry: maxEntry,
    stop: stop.stop,
    side: "long",
    maxPositionPct: t.maxPositionPct,
    buyingPowerLeft: room.cashLeft,
    maxPortfolioHeatPct: t.maxPortfolioHeatPct,
    currentHeatPct: room.currentHeatPct,
    advDollar: price.avgDollarVolume ?? 0,
    maxAdvParticipationPct: t.maxAdvParticipationPct,
  });
  return {
    entry,
    maxEntry,
    stop: stop.stop,
    stopDistancePct: stop.distancePct,
    shares: size.shares,
    positionValue: size.notional,
    riskAmount: size.shares * riskPerShare(maxEntry, stop.stop, "long"),
    limitedBy: size.constraint,
    rejected: size.rejectedReason ?? null,
  };
}

const LABEL_ORDER: Record<TrendLabel, number> = { sell: 0, buy: 1, hold: 2, wait: 3, unknown: 4, pass: 5 };

/** Each company's newest review by each AI. */
function newestReviews(saved: readonly SavedCompanyReview[]): Map<string, CompanyReview[]> {
  const newest = new Map<string, Map<AiName, CompanyReview>>();
  for (const { symbol, review } of saved) {
    const held = newest.get(symbol) ?? new Map<AiName, CompanyReview>();
    if (review.analyzedAt > (held.get(aiOf(review))?.analyzedAt ?? -Infinity)) held.set(aiOf(review), review);
    newest.set(symbol, held);
  }
  return new Map([...newest].map(([symbol, held]) => [symbol, AI_NAMES.flatMap((ai) => held.get(ai) ?? [])]));
}

/** The most recent of a company's reviews, whichever AI made it. */
export function latestReview(reviews: readonly CheckedReview[]): CompanyReview | null {
  return reviews.reduce<CompanyReview | null>((last, { review }) => (last === null || review.analyzedAt > last.analyzedAt ? review : last), null);
}

/** The reviews whose "Get out if" points the next one has to check: those that count, or else the most recent. */
export function reviewsToFollowUp(reviews: readonly CheckedReview[]): CompanyReview[] {
  const counting = reviews.filter((r) => r.counts).map((r) => r.review);
  const latest = latestReview(reviews);
  return counting.length > 0 || latest === null ? counting : [latest];
}

const isoDate = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

/**
 * Only a review checks the news and the "Get out if" points, so the page must say
 * when the last look is behind: new results came out since, or it is too old to count.
 * A company the owner holds needs a first look too.
 */
export function whyAskAgain(review: CompanyReview | null, counts: boolean, facts: CompanyFacts, owned: boolean, now: number): string | null {
  if (review === null) return owned ? "its news has not been checked yet" : null;
  const results = facts.lastEarningsDate;
  if (results !== null && results > review.analyzedAt && results <= now) return `new results came out on ${isoDate(results)}, after the last look at its news`;
  return counts ? null : `the last look at its news, on ${isoDate(review.analyzedAt)}, is too old to count`;
}

const median = (xs: ReadonlyArray<number | null>): number | null => {
  const known = xs.filter((x): x is number => x !== null);
  return known.length === 0 ? null : quantile(known, 0.5);
};

/** Stages, scores, labels and plans from a scan, the saved reviews and the owner's positions. */
export function evaluateTrends(scan: TrendScan, saved: readonly SavedCompanyReview[], portfolio: Portfolio, config: AppConfig, now: number): TrendView {
  const t = config.trends;
  const themes = THEMES.map((theme): ThemeView => {
    const members = scan.companies.filter((c) => c.theme === theme.id);
    return { id: theme.id, name: theme.name, about: theme.about, ...themeStage(members, t) };
  });
  const stageOf = new Map(themes.map((x) => [x.id, x] as const));
  const reviews = newestReviews(saved);
  const held = new Map(portfolio.positions.filter((p) => p.status === "open").map((p) => [p.symbol, p] as const));
  const inTheme = new Map<ThemeId, number>();
  for (const c of scan.companies) if (c.theme !== null && held.has(c.facts.symbol)) inTheme.set(c.theme, (inTheme.get(c.theme) ?? 0) + 1);
  const room = accountRoom(portfolio);
  const defensive = scan.market.regime === "defensive" ? config.regime.defensiveRiskMultiplier : 1;

  const companies = scan.companies.map((c): CompanyView => {
    const theme = c.theme === null ? null : (stageOf.get(c.theme) ?? null);
    const peers = scan.companies.filter((x) => x.theme === c.theme && c.theme !== null).map((x) => x.price);
    const checked = (reviews.get(c.facts.symbol) ?? []).map((review): CheckedReview => ({ review, counts: now - review.analyzedAt <= t.reviewCountsDays * DAY }));
    const reviewCounts = checked.some((r) => r.counts);
    const signals = combinedSignals(checked.filter((r) => r.counts).map((r) => r.review));
    const score = scoreCompany(
      {
        facts: c.facts,
        price: c.price,
        themeExcess: { longPct: median(peers.map((p) => p?.excessLongPct ?? null)), shortPct: median(peers.map((p) => p?.excessShortPct ?? null)) },
        review: signals,
      },
      t,
    );
    const position = held.get(c.facts.symbol) ?? null;
    const stage: Stage = theme?.stage ?? "unknown";
    const input: LabelInput = { facts: c.facts, price: c.price, score: score.total, stage, review: signals, owned: null };
    const label = labelCompany(
      position === null
        ? input
        : { ...input, owned: { stop: scan.splitSuspects.includes(position.id) ? null : position.stop, stopHit: scan.stopHits[position.id] ?? null } },
      t,
      now,
    );
    const exits = exitReasons(input, t);
    const warnings = [...label.warnings];
    if (label.label === "buy") {
      if (scan.market.regime === "defensive") warnings.push("The market is below its 200-day average, so the size is cut in half");
      if (held.size >= t.maxOpenPositions) warnings.push(`You already hold ${held.size} positions, the limit you set`);
      else if (c.theme !== null && (inTheme.get(c.theme) ?? 0) >= t.maxPerTheme) warnings.push(`You already hold ${t.maxPerTheme} companies in this theme; another is close to the same bet`);
    }
    const othersMet = label.conditions.slice(1).every((x) => x.passed);
    return {
      ...label,
      warnings,
      symbol: c.facts.symbol,
      theme: c.theme,
      facts: c.facts,
      price: c.price,
      score,
      plan: c.price !== null && (label.label === "buy" || label.label === "wait") ? trendPlan(c.price, room, defensive, t) : null,
      reviews: checked,
      reviewCounts,
      askAgain: whyAskAgain(latestReview(checked), reviewCounts, c.facts, position !== null, now),
      nextReview: nextReview(c.facts, t, scan.generatedAt, now),
      owned: position !== null,
      signal: { buy: c.price !== null && exits.length === 0 && label.conditions.every((x) => x.passed), exits },
      worthAsking: label.label === "wait" && signals === null && othersMet && score.total + score.aiCanAdd >= t.buyScore,
    };
  });
  companies.sort((a, b) => LABEL_ORDER[a.label] - LABEL_ORDER[b.label] || b.score.total - a.score.total || (a.symbol < b.symbol ? -1 : 1));
  return { themes, companies };
}

// --------------------------------------------------------------------------
// Alerts
// --------------------------------------------------------------------------

export interface TrendChange {
  at: number;
  /** The session the change was seen on. */
  date: string;
  kind: "company" | "theme";
  /** The ticker, or the theme's name. */
  name: string;
  from: string;
  to: string;
  reason: string;
}

/** The label of every company and the stage of every theme as last seen, and what changed since the start. */
export interface TrendLog {
  version: 1;
  labels: Record<string, { label: TrendLabel; owned: boolean; since: string }>;
  stages: Partial<Record<ThemeId, { stage: Stage; since: string }>>;
  changes: TrendChange[];
}

export const LABEL_NAMES: Record<TrendLabel, string> = { buy: "Buy", wait: "Wait", pass: "Pass", hold: "Hold", sell: "Sell", unknown: "No data" };

const MAX_CHANGES = 500;

export function emptyTrendLog(): TrendLog {
  return { version: 1, labels: {}, stages: {}, changes: [] };
}

/**
 * Notes every label and stage that differs from the last time. A gap in the data is
 * not a change: the earlier label stays until there is a real one. Recording a
 * purchase or a sale switches between the two sets of labels, which is not news either.
 */
export function updateTrendLog(log: TrendLog, view: TrendView, date: string, at: number): TrendLog {
  const labels = { ...log.labels };
  const stages = { ...log.stages };
  const fresh: TrendChange[] = [];
  for (const theme of view.themes) {
    if (theme.stage === "unknown") continue;
    const before = stages[theme.id];
    if (before?.stage === theme.stage) continue;
    if (before !== undefined) fresh.push({ at, date, kind: "theme", name: theme.name, from: STAGE_NAMES[before.stage], to: STAGE_NAMES[theme.stage], reason: theme.reason });
    stages[theme.id] = { stage: theme.stage, since: date };
  }
  for (const c of view.companies) {
    if (c.label === "unknown") continue;
    const before = labels[c.symbol];
    if (before?.label === c.label && before.owned === c.owned) continue;
    if (before !== undefined && before.owned === c.owned) {
      fresh.push({ at, date, kind: "company", name: c.symbol, from: LABEL_NAMES[before.label], to: LABEL_NAMES[c.label], reason: c.reasons[0] ?? "" });
    }
    labels[c.symbol] = { label: c.label, owned: c.owned, since: date };
  }
  return { version: 1, labels, stages, changes: [...log.changes, ...fresh].slice(-MAX_CHANGES) };
}

/** The numbers the weekly summary is written from: every theme, last week's changes, and the companies that matter. */
export function weeklyPayload(scan: TrendScan, view: TrendView, log: TrendLog, now: number): Record<string, unknown> {
  const round = (x: number | null): number | null => (x === null ? null : Number(x.toFixed(1)));
  const top = (c: CompanyView): Record<string, unknown> => ({ ticker: c.symbol, company: c.facts.name, label: LABEL_NAMES[c.label], score: round(c.score.total), why: c.reasons[0] ?? null });
  return {
    data_as_of_date: scan.asOfDate,
    today: newYorkDate(now),
    market: { index: "S&P 500 (SPY)", pct_from_200d_average: round(scan.market.pctFromSma) },
    themes: view.themes.map((x) => ({
      theme: x.name,
      stage: STAGE_NAMES[x.stage],
      why: x.reason,
      stage_since: log.stages[x.id]?.since ?? null,
      typical_sales_growth_pct: round(x.growthPct),
      stocks_in_uptrend_pct: round(x.breadthPct),
      points_ahead_of_market_6_months: round(x.excessLongPct),
      points_ahead_of_market_3_months: round(x.excessShortPct),
      best_scores: view.companies.filter((c) => c.theme === x.id && c.label !== "pass").sort((a, b) => b.score.total - a.score.total).slice(0, 3).map(top),
    })),
    changes_last_7_days: log.changes.filter((c) => c.at >= now - 7 * DAY).slice(-40).map((c) => ({ date: c.date, what: c.name, from: c.from, to: c.to, why: c.reason })),
  };
}
