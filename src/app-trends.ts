/**
 * What the Trends tab does: scan, the AIs' reviews and weekly summary, and the owner's
 * positions there. The rules live in engine/ and pipeline/trends.ts; this file loads,
 * saves and puts them in order.
 *
 * After anything that could change a label, the labels are worked out again, changes
 * are written to the alert log, and the paper record's waiting orders are renewed.
 */

import type { AppConfig } from "./config.ts";
import type { Bar } from "./core/indicators.ts";
import { AI_TITLES, aiList } from "./data/ai.ts";
import type { Headline, MarketDataProvider } from "./data/types.ts";
import { type Connection, CONNECTION_KINDS, type ConnectionMap, followedAs, newestConnections, type SavedConnections } from "./engine/connections.ts";
import { selectHeadlines } from "./engine/headlines.ts";
import { type CompanyReview, type CompanyReviewInput, currentShape, pointsToCheck, type SavedCompanyReview, type WeeklySummary } from "./engine/trend-review.ts";
import { driverOf, reliable, WORLD_RULES, type WorldCompany, type WorldLine, worldLines } from "./engine/world-rules.ts";
import { advancePaper, fitPaper, type Indexes, observeLabels, paperReport, placeOrders, startPaper, type TrendPaper } from "./journal/trend-paper.ts";
import { type AiClient, type Answers, askEach, askFirst } from "./pipeline/ask-ais.ts";
import { newYorkDate } from "./pipeline/scan.ts";
import {
  type CompanyView,
  emptyTrendLog,
  evaluateTrends,
  LABEL_NAMES,
  reviewsToFollowUp,
  runTrendScan,
  TREND_SCAN_VERSION,
  type TrendLog,
  type TrendProvider,
  type TrendScan,
  type TrendView,
  updateTrendLog,
  weeklyPayload,
} from "./pipeline/trends.ts";
import { confirmBuy, confirmSell, emptyPortfolio, markPositions, type Portfolio, portfolioReport, removeOpenPosition } from "./portfolio/portfolio.ts";
import { paths, readJson, writeJsonAtomic } from "./store/files.ts";

const DAY = 86_400_000;
const MAX_HEADLINES = 20;
const MAX_SUMMARIES = 60;

/** The latest scan; null when there is none or an older version of the app made it. */
export function loadTrendScan(): TrendScan | null {
  const scan = readJson<TrendScan | null>(paths.trendScan, null);
  return scan !== null && scan.version === TREND_SCAN_VERSION ? scan : null;
}

function requireScan(): TrendScan {
  const scan = loadTrendScan();
  if (scan === null) throw new Error("Run a Trends scan first");
  return scan;
}

export const loadTrendReviews = (): SavedCompanyReview[] => readJson<{ reviews: SavedCompanyReview[] }>(paths.trendReviews, { reviews: [] }).reviews.map(currentShape);
export const loadSummaries = (): WeeklySummary[] => readJson<{ summaries: WeeklySummary[] }>(paths.trendSummaries, { summaries: [] }).summaries;
export const loadConnections = (): SavedConnections[] => readJson<{ connections: SavedConnections[] }>(paths.trendConnections, { connections: [] }).connections;
export const loadTrendLog = (): TrendLog => readJson<TrendLog>(paths.trendLog, emptyTrendLog());
export const loadTrendPaper = (): TrendPaper | null => readJson<TrendPaper | null>(paths.trendPaper, null);

/** The Trends account's own confirmed positions; its size always comes from Settings. */
export function loadTrendPortfolio(config: AppConfig): Portfolio {
  const { equity } = config.trends;
  return { ...readJson<Portfolio>(paths.trendPortfolio, emptyPortfolio(equity)), startingEquity: equity };
}

function evaluate(scan: TrendScan, config: AppConfig, now: number): TrendView {
  return evaluateTrends(scan, loadTrendReviews(), loadTrendPortfolio(config), config, now);
}

/** Every company of the latest scan as the tab shows it now; empty before the first scan. */
export function trendCompanies(config: AppConfig, now: number = Date.now()): TrendView["companies"] {
  const scan = loadTrendScan();
  return scan === null ? [] : evaluate(scan, config, now).companies;
}

/** Works the labels out again and notes what changed. */
function noteChanges(scan: TrendScan, config: AppConfig, now: number): TrendView {
  const view = evaluate(scan, config, now);
  writeJsonAtomic(paths.trendLog, updateTrendLog(loadTrendLog(), view, scan.asOfDate, now));
  return view;
}

/** Reads fresh figures and prices, then updates labels, alerts, positions' prices and the paper record. */
export async function runTrendsScan(config: AppConfig, provider: TrendProvider, log: (message: string) => void): Promise<TrendView> {
  const { scan, histories } = await runTrendScan(config, { provider, positions: loadTrendPortfolio(config).positions, log });
  const now = Date.now();
  writeJsonAtomic(paths.trendScan, scan);

  const portfolio = loadTrendPortfolio(config);
  if (portfolio.positions.some((p) => p.status === "open")) {
    const prices = new Map(scan.companies.flatMap((c) => (c.price === null ? [] : [[c.facts.symbol, c.price.close] as const])));
    writeJsonAtomic(paths.trendPortfolio, markPositions(portfolio, prices, scan.companies.find((c) => c.price !== null)?.price?.time ?? now));
  }

  const view = noteChanges(scan, config, now);
  const indexes: Indexes = {
    market: histories.get(config.technical.benchmark) as readonly Bar[],
    growth: histories.get(config.trends.growthIndex) as readonly Bar[],
  };
  const paper = fitPaper(loadTrendPaper() ?? startPaper(config.trends.equity, indexes, now), config.trends.equity);
  const advanced = advancePaper(paper, histories, indexes, config);
  writeJsonAtomic(paths.trendPaper, observeLabels(placeOrders(advanced, view, scan, config, now), view, now));

  const count = (label: CompanyView["label"]): number => view.companies.filter((c) => c.label === label).length;
  log(`${view.companies.length} companies checked: ${count("buy")} Buy, ${count("wait")} Wait, ${count("pass")} Pass, ${count("hold")} Hold, ${count("sell")} Sell`);
  for (const p of scan.problems) log(p);
  return view;
}

/** Looks a company's connections up unless a recent map exists. One answer is enough, so only one AI does it. A failure is reported; it must not cost the owner the review. */
async function updateConnections(c: CompanyView, theme: string | null, ais: readonly AiClient[], config: AppConfig, log: (message: string) => void): Promise<void> {
  const known = newestConnections(loadConnections()).get(c.symbol);
  if (known !== undefined && Date.now() - known.foundAt < config.trends.connections.refreshEveryDays * DAY) return;
  try {
    const map = await askFirst(ais, (ai) => ai.trends.connections({ facts: c.facts, theme, reviewDate: newYorkDate(Date.now()) }), log);
    writeJsonAtomic(paths.trendConnections, { connections: [...loadConnections(), { symbol: c.symbol, map }] });
    log(`${c.symbol}: ${CONNECTION_KINDS.reduce((n, k) => n + map.links[k].length, 0)} connections found`);
  } catch (error) {
    log(`Could not look up who ${c.symbol} is connected to: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/** A review of one company by each of `ais`, on request, and its connections when they are due. They are kept for good and shape the label for as long as Settings says. */
export async function reviewCompany(
  symbol: string,
  ais: readonly AiClient[],
  provider: Pick<MarketDataProvider, "headlines">,
  config: AppConfig,
  log: (message: string) => void,
): Promise<Answers<CompanyReview>> {
  const scan = requireScan();
  const company = evaluate(scan, config, Date.now());
  const c = company.companies.find((x) => x.symbol === symbol);
  if (c === undefined) throw new Error(`${symbol} is not in the latest Trends scan`);
  const { providerSymbol } = c.facts;

  let headlines: Headline[] = [];
  try {
    headlines = selectHeadlines(await provider.headlines(providerSymbol), providerSymbol, Date.now(), { lookbackDays: config.trends.newsLookbackDays, maxHeadlines: MAX_HEADLINES });
  } catch (error) {
    log(`Could not load headlines (${error instanceof Error ? error.message : String(error)}); the news check goes on without them`);
  }

  log(`${aiList(ais.map((a) => a.name))} ${ais.length === 1 ? "is" : "are"} researching ${symbol}`);
  const theme = company.themes.find((t) => t.id === c.theme) ?? null;
  const connections = updateConnections(c, theme?.name ?? null, ais, config, log);
  const question: CompanyReviewInput = {
    facts: c.facts,
    price: c.price,
    score: c.score,
    label: LABEL_NAMES[c.label],
    reasons: c.reasons,
    theme: theme === null ? null : { name: theme.name, stage: theme },
    headlines,
    earlierPoints: pointsToCheck(reviewsToFollowUp(c.reviews)),
    dataAsOfDate: scan.asOfDate,
    reviewDate: newYorkDate(Date.now()),
  };
  const result = await askEach(ais, (ai) => ai.trends.review(question));
  await connections;
  // Saved together, so the label never moves on half of the answers. Read again now that nothing is awaited, so nothing saved meanwhile is lost.
  writeJsonAtomic(paths.trendReviews, { reviews: [...loadTrendReviews(), ...result.answers.map((review) => ({ symbol, review }))] });

  const now = Date.now();
  const latest = requireScan();
  const view = noteChanges(latest, config, now);
  const paper = loadTrendPaper();
  // Orders are only as good as their prices: an old scan places none.
  if (paper !== null && now - latest.generatedAt < DAY) writeJsonAtomic(paths.trendPaper, observeLabels(placeOrders(fitPaper(paper, config.trends.equity), view, latest, config, now), view, now));
  const after = view.companies.find((x) => x.symbol === symbol);
  if (after !== undefined) log(`${symbol}: ${LABEL_NAMES[after.label]}, score ${after.score.total.toFixed(0)}`);
  for (const f of result.failed) log(`${AI_TITLES[f.ai]} gave no answer: ${f.message}`);
  return result;
}

/** The one-page summary of the week, on request. One is enough, so only one AI writes it. */
export async function writeSummary(ais: readonly AiClient[], config: AppConfig, log: (message: string) => void): Promise<WeeklySummary> {
  const scan = requireScan();
  const now = Date.now();
  log("Looking up what moved the themes this week");
  const payload = weeklyPayload(scan, evaluate(scan, config, now), loadTrendLog(), now);
  const summary = await askFirst(ais, (ai) => ai.trends.weekly(payload, scan.asOfDate), log);
  writeJsonAtomic(paths.trendSummaries, { summaries: [...loadSummaries(), summary].slice(-MAX_SUMMARIES) });
  log("The weekly summary is ready");
  return summary;
}

export interface TrendPurchase {
  symbol: string;
  shares: number;
  entryPrice: number;
  /** Defaults to the plan's stop. */
  stop?: number;
}

/** Records a purchase the owner made; its label switches to Hold or Sell. */
export function recordTrendPurchase(config: AppConfig, request: TrendPurchase, now: number = Date.now()): void {
  const scan = requireScan();
  const c = evaluate(scan, config, now).companies.find((x) => x.symbol === request.symbol.toUpperCase());
  if (c === undefined) throw new Error(`${request.symbol} is not in the latest Trends scan`);
  const portfolio = loadTrendPortfolio(config);
  if (c.owned) throw new Error(`${c.symbol} is already an open position; record its sale first`);
  const stop = request.stop ?? c.plan?.stop;
  if (stop === undefined) throw new Error(`${c.symbol} has no plan in the latest scan; enter a stop`);
  const updated = confirmBuy(portfolio, {
    symbol: c.symbol,
    providerSymbol: c.facts.providerSymbol,
    industry: c.facts.industry,
    sector: c.facts.sector,
    shares: request.shares,
    entryPrice: request.entryPrice,
    entryDate: newYorkDate(now),
    stop,
    target: null,
  });
  const close = c.price === null ? new Map<string, number>() : new Map([[c.symbol, c.price.close]]);
  writeJsonAtomic(paths.trendPortfolio, markPositions(updated, close, c.price?.time ?? now));
  noteChanges(scan, config, now);
}

function changePositions(config: AppConfig, change: (portfolio: Portfolio) => Portfolio, now: number): void {
  writeJsonAtomic(paths.trendPortfolio, change(loadTrendPortfolio(config)));
  const scan = loadTrendScan();
  if (scan !== null) noteChanges(scan, config, now);
}

export function recordTrendSale(config: AppConfig, id: string, exitPrice: number, now: number = Date.now()): void {
  changePositions(config, (p) => confirmSell(p, id, exitPrice, newYorkDate(now)), now);
}

export function removeTrendPurchase(config: AppConfig, id: string, now: number = Date.now()): void {
  changePositions(config, (p) => removeOpenPosition(p, id), now);
}

/** Open positions recorded on any tab: the world rules ask what the owner has, not where it was written down. */
function ownedCompanies(config: AppConfig): WorldCompany[] {
  const others = [paths.portfolio, paths.dipPortfolio].map((file) => readJson<Pick<Portfolio, "positions">>(file, { positions: [] }));
  return [loadTrendPortfolio(config), ...others].flatMap((p) => p.positions.filter((x) => x.status === "open"));
}

/** What the world rules say now; null when the last scan did not read those prices. */
export function worldNow(scan: TrendScan, config: AppConfig): WorldLine[] | null {
  return scan.world === undefined ? null : worldLines(scan.world, scan.companies.map((c) => c.facts), ownedCompanies(config), config.trends.world);
}

/** All eight rules and how often each held, for the reader who wants to see them. */
function worldRuleList(config: AppConfig): unknown[] {
  const { world } = config.trends;
  return WORLD_RULES.map((r) => ({
    driver: driverOf(r.driver).name,
    group: r.group,
    whenUp: r.whenUp,
    why: r.why,
    up: { ...r.held.up, reliable: reliable(r.held.up, world) },
    down: { ...r.held.down, reliable: reliable(r.held.down, world) },
  }));
}

/** Every known map, with the connected companies the tool follows itself marked. */
function connectionsView(scan: TrendScan): Record<string, Omit<ConnectionMap, "links"> & { links: Record<string, Array<Connection & { followed: string | null }>> }> {
  const companies = scan.companies.map((c) => ({ symbol: c.facts.symbol, name: c.facts.name }));
  return Object.fromEntries(
    [...newestConnections(loadConnections())].map(([symbol, map]) => [
      symbol,
      { ...map, links: Object.fromEntries(CONNECTION_KINDS.map((k) => [k, map.links[k].map((l) => ({ ...l, followed: followedAs(l, companies) }))])) },
    ]),
  );
}

/** Everything the Trends tab shows. */
export function trendsState(config: AppConfig, now: number = Date.now()): unknown {
  const scan = loadTrendScan();
  const view = scan === null ? null : evaluate(scan, config, now);
  const paper = loadTrendPaper();
  const log = loadTrendLog();
  return {
    scan: scan === null ? null : { asOfDate: scan.asOfDate, generatedAt: scan.generatedAt, market: scan.market, problems: scan.problems },
    view,
    world: scan === null ? null : worldNow(scan, config),
    worldRules: worldRuleList(config),
    connections: scan === null ? {} : connectionsView(scan),
    portfolio: portfolioReport(loadTrendPortfolio(config)),
    changes: [...log.changes].reverse().slice(0, 60),
    since: Object.fromEntries(Object.entries(log.labels).map(([symbol, x]) => [symbol, x.since])),
    paper: paper === null ? null : paperReport(paper),
    summary: loadSummaries().at(-1) ?? null,
    settings: config.trends,
  };
}
