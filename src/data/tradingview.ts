/**
 * TradingView market data provider.
 *
 * Three transports, all TradingView infrastructure:
 *   - Screening and fundamentals go to the public scanner endpoint over HTTPS.
 *     The bundled library only wraps that endpoint for fixed ticker lists, so the
 *     whole-market filter is sent directly with the same request format.
 *   - Daily price history streams over the library's WebSocket chart session.
 *   - News headlines come from the public headlines endpoint over HTTPS.
 *
 * The library resolves from node_modules when installed, otherwise from the
 * vendored bundle (see vendor.ts).
 */

import type { Bar } from "../core/indicators.ts";
import type {
  ClosePoint,
  CloseProvider,
  CompanyDataProvider,
  CompanyFacts,
  Fundamentals,
  GrowthCriteria,
  GrowthSearchProvider,
  Headline,
  MarketDataProvider,
  ScreenCriteria,
  SmallCompanyCriteria,
  SmallCompanyFacts,
  SmallCompanyProvider,
  SmallCompanySearch,
} from "./types.ts";
import { loadDependency } from "./vendor.ts";

// --------------------------------------------------------------------------
// Minimal typing for the parts of the vendored library this file uses.
// --------------------------------------------------------------------------

interface TvPeriod {
  /** Session open, UNIX seconds. */
  time: number;
  open: number;
  close: number;
  max: number;
  min: number;
  volume: number;
}

interface TvChartSession {
  setMarket(
    symbol: string,
    options: { timeframe: string; range: number; adjustment?: "splits" | "dividends" },
  ): void;
  onUpdate(cb: () => void): void;
  onError(cb: (...errors: unknown[]) => void): void;
  onSymbolLoaded(cb: () => void): void;
  delete(): void;
  readonly periods: TvPeriod[];
}

interface TvClient {
  Session: { Chart: new () => TvChartSession };
  end(): Promise<void> | void;
}

interface TvModule {
  Client: new (options?: Record<string, unknown>) => TvClient;
}

const tv = loadDependency<TvModule>("@mathieuc/tradingview", "tradingview.cjs");

// --------------------------------------------------------------------------
// Scanner
// --------------------------------------------------------------------------

const SCANNER_URL = "https://scanner.tradingview.com/america/scan";
const NEWS_URL = "https://news-headlines.tradingview.com/v2/headlines";
const STORY_URL = "https://news-headlines.tradingview.com/v2/story";

/**
 * Columns requested from the scanner. Every name here was verified against the live
 * endpoint: the scanner does not reject unknown columns, it silently returns null
 * for them, so an unverified name looks exactly like missing data.
 */
const COLUMNS = [
  "name",
  "description",
  "isin",
  "exchange",
  "sector",
  "industry",
  "close",
  "average_volume_90d_calc",
  "market_cap_basic",
  "earnings_per_share_fy",
  "earnings_per_share_forecast_next_fy",
  "total_revenue_fy",
  "revenue_forecast_next_fy",
  "fiscal_period_fy",
  "earnings_per_share_diluted_yoy_growth_ttm",
  "total_revenue_yoy_growth_ttm",
  "gross_margin_ttm",
  "operating_margin_ttm",
  "net_margin_ttm",
  "return_on_equity_fq",
  "debt_to_equity_fq",
  "free_cash_flow_ttm",
  "price_earnings_ttm",
  "price_earnings_growth_ttm",
  "price_target_average",
  "earnings_release_next_date",
  "SMA20",
  "SMA50",
  "SMA200",
  "RSI",
] as const;

type Column = (typeof COLUMNS)[number];

/** Columns for the Trends tab, verified against the live endpoint on 2026-12-23 like the ones above. */
export const COMPANY_COLUMNS = [
  "description",
  "sector",
  "industry",
  "close",
  "market_cap_basic",
  "enterprise_value_current",
  "total_revenue_ttm",
  "total_revenue_yoy_growth_fq",
  "total_revenue_yoy_growth_ttm",
  "total_revenue_fq_h",
  "gross_margin_ttm",
  "operating_margin_ttm",
  "cash_n_short_term_invest_fq",
  "net_debt_fq",
  "free_cash_flow_ttm",
  "share_buyback_ratio_fy",
  "share_buyback_ratio_fq",
  "earnings_release_next_date",
  "earnings_release_date",
  "ipo_offer_date",
] as const;

/** The Gold mines search reads these after the company columns; verified against the live endpoint on 2026-12-24. */
export const SMALL_COMPANY_COLUMNS = ["total_assets_fq", "average_volume_90d_calc", "SMA200", "Perf.Y"] as const;

interface ScannerResponse {
  totalCount?: number;
  data?: Array<{ s: string; d: unknown[] }>;
  error?: string;
}

interface ScannerFilter {
  left: string;
  operation: "equal" | "in_range" | "egreater" | "eless" | "greater";
  right: string | number | string[];
}

function num(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function str(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

/**
 * Percentage growth from a reported actual to an estimate.
 *
 * Returns null for a zero or negative base: growth "from -0.50 to 1.20" has no
 * meaningful percentage, and reporting one would let loss-makers sail through a
 * growth filter on an arithmetic artefact.
 */
export function forwardGrowthPct(estimate: number | null, actual: number | null): number | null {
  if (estimate === null || actual === null) return null;
  if (actual <= 0) return null;
  return (estimate / actual - 1) * 100;
}

/** Converts one scanner row into the provider-neutral fundamentals record. */
export function toFundamentals(providerSymbol: string, row: readonly unknown[], asOf: number): Fundamentals {
  const get = (column: Column): unknown => row[COLUMNS.indexOf(column)];

  const price = num(get("close"));
  const epsActual = num(get("earnings_per_share_fy"));
  const epsEstimate = num(get("earnings_per_share_forecast_next_fy"));
  const revenueActual = num(get("total_revenue_fy"));
  const revenueEstimate = num(get("revenue_forecast_next_fy"));
  const earningsSeconds = num(get("earnings_release_next_date"));

  return {
    symbol: providerSymbol.includes(":") ? (providerSymbol.split(":")[1] as string) : providerSymbol,
    providerSymbol,
    isin: str(get("isin")),
    name: str(get("description")),
    exchange: str(get("exchange")),
    sector: str(get("sector")),
    industry: str(get("industry")),
    price,
    marketCap: num(get("market_cap_basic")),
    avgVolume: num(get("average_volume_90d_calc")),
    epsGrowthFwdPct: forwardGrowthPct(epsEstimate, epsActual),
    salesGrowthFwdPct: forwardGrowthPct(revenueEstimate, revenueActual),
    epsGrowthNext5YPct: null,
    salesGrowthNext5YPct: null,
    fiscalYearReported: str(get("fiscal_period_fy")),
    epsGrowthTtmPct: num(get("earnings_per_share_diluted_yoy_growth_ttm")),
    salesGrowthTtmPct: num(get("total_revenue_yoy_growth_ttm")),
    grossMarginPct: num(get("gross_margin_ttm")),
    operatingMarginPct: num(get("operating_margin_ttm")),
    netMarginPct: num(get("net_margin_ttm")),
    returnOnEquityPct: num(get("return_on_equity_fq")),
    debtToEquity: num(get("debt_to_equity_fq")),
    freeCashFlow: num(get("free_cash_flow_ttm")),
    peRatio: num(get("price_earnings_ttm")),
    forwardPeRatio: price !== null && epsEstimate !== null && epsEstimate > 0 ? price / epsEstimate : null,
    pegRatio: num(get("price_earnings_growth_ttm")),
    priceTarget: num(get("price_target_average")),
    earningsDate: earningsSeconds === null ? null : earningsSeconds * 1000,
    reference: {
      sma20: num(get("SMA20")),
      sma50: num(get("SMA50")),
      sma200: num(get("SMA200")),
      rsi14: num(get("RSI")),
    },
    asOf,
  };
}

/** Growth from `base` to `value` in percent; null when either is missing or the base is not positive. */
function growthPct(value: number | null | undefined, base: number | null | undefined): number | null {
  return value === null || value === undefined || base === null || base === undefined || base <= 0 ? null : (value / base - 1) * 100;
}

/** Far more than the search finds (54 on 2026-12-24); it only guards against criteria set to nothing. */
const GROWTH_SEARCH_LIMIT = 300;

/** 2,204 companies on 2026-12-24. When the list is cut the scan says so. */
const SMALL_COMPANY_LIMIT = 4_000;

/** How far the quarterly history may be from the reported growth and still be trusted, in percentage points. */
const HISTORY_TOLERANCE_PTS = 5;

/** Converts one scanner row into a company's facts. */
export function toCompanyFacts(providerSymbol: string, row: readonly unknown[], asOf: number): CompanyFacts {
  const get = (column: (typeof COMPANY_COLUMNS)[number]): unknown => row[COMPANY_COLUMNS.indexOf(column)];
  const seconds = (value: unknown): number | null => {
    const s = num(value);
    return s === null ? null : s * 1000;
  };

  // Newest quarter first. Some companies report half-years, or restate: when the history
  // does not reproduce the reported growth, the quarter before it cannot be trusted either.
  const history = get("total_revenue_fq_h");
  const quarters = Array.isArray(history) ? history.map(num) : [];
  const derived = growthPct(quarters[0], quarters[4]);
  const reported = num(get("total_revenue_yoy_growth_fq"));
  const consistent = derived !== null && (reported === null || Math.abs(derived - reported) <= HISTORY_TOLERANCE_PTS);

  const lastFour = quarters.slice(0, 4);
  const summed = lastFour.length === 4 && lastFour.every((q) => q !== null) ? lastFour.reduce<number>((a, q) => a + (q ?? 0), 0) : null;
  // A young company has no year before to compare with, and the provider then reports a yearly
  // change of 0 (Andersen on 2026-12-24: 0, with 38% new shares in its last quarter alone).
  const yearBuyback = num(get("share_buyback_ratio_fy"));
  const buyback = yearBuyback === null ? null : Math.min(yearBuyback, num(get("share_buyback_ratio_fq")) ?? yearBuyback);

  return {
    symbol: providerSymbol.includes(":") ? (providerSymbol.split(":")[1] as string) : providerSymbol,
    providerSymbol,
    name: str(get("description")),
    sector: str(get("sector")),
    industry: str(get("industry")),
    price: num(get("close")),
    marketCap: num(get("market_cap_basic")),
    enterpriseValue: num(get("enterprise_value_current")),
    revenueTtm: num(get("total_revenue_ttm")) ?? summed,
    salesGrowthQuarterPct: reported ?? derived,
    salesGrowthPriorQuarterPct: consistent ? growthPct(quarters[1], quarters[5]) : null,
    salesGrowthTtmPct: num(get("total_revenue_yoy_growth_ttm")),
    grossMarginPct: num(get("gross_margin_ttm")),
    operatingMarginPct: num(get("operating_margin_ttm")),
    cash: num(get("cash_n_short_term_invest_fq")),
    netDebt: num(get("net_debt_fq")),
    freeCashFlowTtm: num(get("free_cash_flow_ttm")),
    // The provider reports buybacks: a positive ratio is a shrinking share count.
    shareCountGrowthPct: buyback === null ? null : -buyback,
    earningsDate: seconds(get("earnings_release_next_date")),
    lastEarningsDate: seconds(get("earnings_release_date")),
    listedDate: seconds(get("ipo_offer_date")),
    asOf,
  };
}

/** Converts one scanner row of the company columns followed by the small-company ones. */
export function toSmallCompanyFacts(providerSymbol: string, row: readonly unknown[], asOf: number): SmallCompanyFacts {
  const facts = toCompanyFacts(providerSymbol, row, asOf);
  const extra = (column: (typeof SMALL_COMPANY_COLUMNS)[number]): number | null => num(row[COMPANY_COLUMNS.length + SMALL_COMPANY_COLUMNS.indexOf(column)]);
  const volume = extra("average_volume_90d_calc");
  return {
    ...facts,
    totalAssets: extra("total_assets_fq"),
    avgDollarVolume: volume === null || facts.price === null ? null : volume * facts.price,
    sma200: extra("SMA200"),
    yearReturnPct: extra("Perf.Y"),
  };
}

/** Converts the news endpoint's items into headlines, newest first, skipping malformed ones. */
/** What a stock or fund costs now; TradingView gives these prices 15 minutes late without an account. */
const QUOTE_COLUMNS = ["description", "close", "open", "low", "time", "current_session"] as const;

export interface StockQuote {
  name: string | null;
  price: number;
  open: number;
  low: number;
  /** Start of the session the prices belong to, epoch ms. */
  time: number;
  /** Whether the regular session was running at the time of the price. */
  trading: boolean;
}

export function toQuote(symbol: string, row: readonly unknown[]): StockQuote {
  const [name, price, open, low, time] = [str(row[0]), num(row[1]), num(row[2]), num(row[3]), num(row[4])];
  if (price === null || open === null || low === null || time === null || !(low > 0) || price < low || open < low) throw new Error(`${symbol}: its current price could not be read`);
  return { name, price, open, low, time: time * 1000, trading: row[5] === "market" };
}

export function toHeadlines(items: unknown): Headline[] {
  if (!Array.isArray(items)) return [];
  const out: Headline[] = [];
  for (const raw of items) {
    if (typeof raw !== "object" || raw === null) continue;
    const item = raw as Record<string, unknown>;
    const title = str(item.title)?.trim() ?? null;
    const published = num(item.published);
    if (title === null || title.length === 0 || published === null) continue;
    const related = Array.isArray(item.relatedSymbols) ? item.relatedSymbols : [];
    const storyPath = str(item.storyPath);
    out.push({
      id: str(item.id),
      title,
      source: str(item.source) ?? str(item.provider),
      published: published * 1000,
      relatedSymbols: related
        .map((r) => (typeof r === "object" && r !== null ? str((r as Record<string, unknown>).symbol) : null))
        .filter((s): s is string => s !== null),
      url: str(item.link) ?? (storyPath === null ? null : `https://www.tradingview.com${storyPath}`),
    });
  }
  return out.sort((a, b) => b.published - a.published);
}

/** Plain text of a story body in the news endpoint's tree format: paragraphs of text, symbols and links. */
export function storyText(node: unknown): string {
  if (typeof node === "string") return node;
  if (typeof node !== "object" || node === null) return "";
  const n = node as { type?: unknown; children?: unknown; params?: { text?: unknown } };
  const inner = Array.isArray(n.children) ? n.children.map(storyText).join("") : typeof n.params?.text === "string" ? n.params.text : "";
  return n.type === "p" ? `${inner.trim()}\n\n` : inner;
}

async function postScanner(body: Record<string, unknown>): Promise<ScannerResponse> {
  const response = await fetch(SCANNER_URL, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(20_000),
  });
  const text = await response.text();
  let parsed: ScannerResponse;
  try {
    parsed = JSON.parse(text) as ScannerResponse;
  } catch {
    throw new Error(`TradingView scanner returned non-JSON (HTTP ${response.status}): ${text.slice(0, 200)}`);
  }
  if (!response.ok || parsed.error) {
    throw new Error(`TradingView scanner error (HTTP ${response.status}): ${parsed.error ?? text.slice(0, 200)}`);
  }
  return parsed;
}

// --------------------------------------------------------------------------
// Daily bar completeness
// --------------------------------------------------------------------------

const NY_FORMAT = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/New_York",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

function newYorkParts(ms: number): { date: string; minutes: number } {
  const parts = Object.fromEntries(NY_FORMAT.formatToParts(ms).map((p) => [p.type, p.value]));
  return {
    date: `${parts.year}-${parts.month}-${parts.day}`,
    minutes: Number(parts.hour) * 60 + Number(parts.minute),
  };
}

/** US equities settle their daily bar after the 16:00 close; 15 minutes of slack for data. */
const SESSION_FINAL_MINUTES = 16 * 60 + 15;

/**
 * True once a US-equity daily bar can no longer change.
 *
 * Decided on the New York calendar so it is correct through DST changes and does
 * not depend on whether the provider stamps bars at midnight or at the open. On
 * early-close days the bar is treated as final at the normal time, which errs on
 * the safe side by a few hours.
 */
export function isDailyBarComplete(barTimeMs: number, nowMs: number): boolean {
  const bar = newYorkParts(barTimeMs);
  const now = newYorkParts(nowMs);
  if (bar.date < now.date) return true;
  if (bar.date > now.date) return false;
  return now.minutes >= SESSION_FINAL_MINUTES;
}

/**
 * Converts raw library periods to validated, oldest-first bars.
 * Throws on malformed data rather than feeding it to the indicators.
 */
export function toBars(symbol: string, periods: readonly TvPeriod[], nowMs: number): Bar[] {
  const byTime = new Map<number, TvPeriod>();
  for (const p of periods) byTime.set(p.time, p);
  const sorted = [...byTime.values()].sort((a, b) => a.time - b.time);

  const bars: Bar[] = [];
  for (const p of sorted) {
    const bar: Bar = {
      time: p.time * 1000,
      open: p.open,
      high: p.max,
      low: p.min,
      close: p.close,
      volume: p.volume,
    };
    const values = [bar.open, bar.high, bar.low, bar.close, bar.volume];
    const iso = new Date(bar.time).toISOString().slice(0, 10);
    if (!values.every((v) => typeof v === "number" && Number.isFinite(v))) {
      throw new Error(`${symbol}: non-numeric bar on ${iso}`);
    }
    if (bar.low <= 0 || bar.volume < 0) {
      throw new Error(`${symbol}: non-positive price or negative volume on ${iso}`);
    }
    // A tolerance of one part in a million absorbs float noise from the feed.
    const eps = bar.high * 1e-6;
    if (bar.high + eps < Math.max(bar.open, bar.close) || bar.low - eps > Math.min(bar.open, bar.close)) {
      throw new Error(`${symbol}: bar on ${iso} has open/close outside its high-low range`);
    }
    bars.push(bar);
  }

  const last = bars[bars.length - 1];
  if (last !== undefined && !isDailyBarComplete(last.time, nowMs)) bars.pop();
  return bars;
}

/** Commodities and currencies open the evening before in New York; this many hours later every session is on its own date. */
const EVENING_OPEN_MS = 7 * 3_600_000;

/**
 * Daily closes of something the indicators never see, so a missing volume, open or
 * range is no reason to refuse it. The close itself must be a positive number.
 */
export function toCloses(symbol: string, periods: readonly TvPeriod[], nowMs: number): ClosePoint[] {
  const byDate = new Map<string, number>();
  for (const p of [...periods].sort((a, b) => a.time - b.time)) {
    const session = p.time * 1000 + EVENING_OPEN_MS;
    const { date } = newYorkParts(session);
    if (!(Number.isFinite(p.close) && p.close > 0)) throw new Error(`${symbol}: no usable close on ${date}`);
    if (isDailyBarComplete(session, nowMs)) byDate.set(date, p.close);
  }
  return [...byDate].map(([date, close]) => ({ date, close }));
}

// --------------------------------------------------------------------------
// Provider
// --------------------------------------------------------------------------

export interface TradingViewOptions {
  /** Maximum chart sessions open at once. */
  concurrency?: number;
  /** Per-symbol history timeout. */
  historyTimeoutMs?: number;
  /** Clock override for tests and replays. */
  now?: () => number;
}

export class TradingViewProvider implements MarketDataProvider, CloseProvider, CompanyDataProvider, GrowthSearchProvider, SmallCompanyProvider {
  readonly name = "TradingView";

  #client: TvClient | null = null;
  #active = 0;
  #queue: Array<() => void> = [];
  readonly #concurrency: number;
  readonly #historyTimeoutMs: number;
  readonly #now: () => number;

  constructor(options: TradingViewOptions = {}) {
    this.#concurrency = options.concurrency ?? 4;
    this.#historyTimeoutMs = options.historyTimeoutMs ?? 25_000;
    this.#now = options.now ?? Date.now;
  }

  async screen(criteria: ScreenCriteria): Promise<Fundamentals[]> {
    const filter: ScannerFilter[] = [
      { left: "type", operation: "in_range", right: ["stock", "dr"] },
      { left: "exchange", operation: "in_range", right: ["NASDAQ", "NYSE", "AMEX"] },
      { left: "close", operation: "egreater", right: criteria.minPrice },
      { left: "average_volume_90d_calc", operation: "egreater", right: criteria.minAvgVolume },
      { left: "market_cap_basic", operation: "egreater", right: criteria.minMarketCap },
      ...criteria.requireAboveSma.map(
        (period): ScannerFilter => ({ left: "close", operation: "greater", right: `SMA${period}` }),
      ),
    ];

    const response = await postScanner({
      markets: ["america"],
      symbols: { query: { types: [] }, tickers: [] },
      options: { lang: "en" },
      filter,
      columns: COLUMNS,
      sort: { sortBy: "market_cap_basic", sortOrder: "desc" },
      range: [0, criteria.limit],
    });
    const asOf = this.#now();
    return (response.data ?? []).map((row) => toFundamentals(row.s, row.d, asOf));
  }

  async fundamentals(providerSymbols: string[]): Promise<Fundamentals[]> {
    if (providerSymbols.length === 0) return [];
    const response = await postScanner({ symbols: { tickers: providerSymbols }, columns: COLUMNS });
    const asOf = this.#now();
    return (response.data ?? []).map((row) => toFundamentals(row.s, row.d, asOf));
  }

  /** Current prices by symbol; a symbol the source does not know is left out. */
  async quotes(providerSymbols: string[]): Promise<Map<string, StockQuote>> {
    if (providerSymbols.length === 0) return new Map();
    const response = await postScanner({ symbols: { tickers: providerSymbols }, columns: QUOTE_COLUMNS });
    return new Map((response.data ?? []).map((row) => [row.s, toQuote(row.s, row.d)]));
  }

  async companies(providerSymbols: string[]): Promise<CompanyFacts[]> {
    if (providerSymbols.length === 0) return [];
    const response = await postScanner({ symbols: { tickers: providerSymbols }, columns: COMPANY_COLUMNS });
    const asOf = this.#now();
    return (response.data ?? []).map((row) => toCompanyFacts(row.s, row.d, asOf));
  }

  async fastGrowers(criteria: GrowthCriteria): Promise<CompanyFacts[]> {
    const atLeast = (left: string, right: number): ScannerFilter => ({ left, operation: "egreater", right });
    const response = await postScanner({
      markets: ["america"],
      symbols: { query: { types: [] }, tickers: [] },
      options: { lang: "en" },
      filter: [
        { left: "type", operation: "in_range", right: ["stock", "dr"] },
        { left: "exchange", operation: "in_range", right: ["NASDAQ", "NYSE", "AMEX"] },
        atLeast("market_cap_basic", criteria.minMarketCap),
        atLeast("total_revenue_ttm", criteria.minRevenueTtm),
        atLeast("total_revenue_yoy_growth_fq", criteria.minGrowthPct),
        atLeast("total_revenue_yoy_growth_ttm", criteria.minGrowthPct),
        atLeast("gross_margin_ttm", criteria.minGrossMarginPct),
        { left: "close", operation: "greater", right: "SMA200" },
      ],
      columns: COMPANY_COLUMNS,
      sort: { sortBy: "market_cap_basic", sortOrder: "desc" },
      range: [0, GROWTH_SEARCH_LIMIT],
    });
    const asOf = this.#now();
    return (response.data ?? []).map((row) => toCompanyFacts(row.s, row.d, asOf));
  }

  async smallCompanies(criteria: SmallCompanyCriteria, index: string): Promise<SmallCompanySearch> {
    const [response, indexResponse] = await Promise.all([
      postScanner({
        markets: ["america"],
        symbols: { query: { types: [] }, tickers: [] },
        options: { lang: "en" },
        filter: [
          { left: "type", operation: "in_range", right: ["stock", "dr"] },
          { left: "exchange", operation: "in_range", right: ["NASDAQ", "NYSE", "AMEX"] },
          { left: "market_cap_basic", operation: "egreater", right: criteria.minMarketCap },
          { left: "market_cap_basic", operation: "eless", right: criteria.maxMarketCap },
          { left: "total_revenue_ttm", operation: "egreater", right: criteria.minRevenueTtm },
        ] satisfies ScannerFilter[],
        columns: [...COMPANY_COLUMNS, ...SMALL_COMPANY_COLUMNS],
        sort: { sortBy: "market_cap_basic", sortOrder: "desc" },
        range: [0, SMALL_COMPANY_LIMIT],
      }),
      postScanner({ symbols: { tickers: [index] }, columns: ["Perf.Y"] }),
    ]);
    const asOf = this.#now();
    const companies = (response.data ?? []).map((row) => toSmallCompanyFacts(row.s, row.d, asOf));
    return { companies, found: response.totalCount ?? companies.length, indexYearPct: num(indexResponse.data?.[0]?.d[0]) };
  }

  async headlines(providerSymbol: string): Promise<Headline[]> {
    const url = `${NEWS_URL}?client=web&lang=en&symbol=${encodeURIComponent(providerSymbol)}`;
    const response = await fetch(url, { signal: AbortSignal.timeout(15_000) });
    if (!response.ok) throw new Error(`TradingView news HTTP ${response.status} for ${providerSymbol}`);
    const body = (await response.json()) as { items?: unknown };
    return toHeadlines(body.items);
  }

  async fundamentalsByIsin(isins: string[]): Promise<Fundamentals[]> {
    if (isins.length === 0) return [];
    const response = await postScanner({
      markets: ["america"],
      symbols: { query: { types: [] }, tickers: [] },
      options: { lang: "en" },
      filter: [
        { left: "isin", operation: "in_range", right: isins },
        { left: "type", operation: "in_range", right: ["stock", "dr"] },
        { left: "exchange", operation: "in_range", right: ["NASDAQ", "NYSE", "AMEX"] },
      ],
      columns: COLUMNS,
      range: [0, isins.length * 2],
    });
    const asOf = this.#now();
    return (response.data ?? []).map((row) => toFundamentals(row.s, row.d, asOf));
  }

  async articleText(headline: Headline): Promise<string | null> {
    if (headline.id === null) return null;
    const url = `${STORY_URL}?id=${encodeURIComponent(headline.id)}&lang=en`;
    const response = await fetch(url, { signal: AbortSignal.timeout(15_000) });
    if (!response.ok) throw new Error(`TradingView story HTTP ${response.status} for ${headline.id}`);
    const body = (await response.json()) as { astDescription?: unknown };
    const text = storyText(body.astDescription).replace(/\n{3,}/g, "\n\n").trim();
    return text.length === 0 ? null : text;
  }

  async history(providerSymbol: string, bars: number): Promise<Bar[]> {
    if (!Number.isInteger(bars) || bars < 1) throw new Error(`history: bars must be a positive integer, got ${bars}`);
    await this.#acquire();
    try {
      // One extra bar, because the in-progress session bar is dropped afterwards.
      const periods = await this.#fetchPeriods(providerSymbol, bars + 1);
      const result = toBars(providerSymbol, periods, this.#now());
      return result.slice(-bars);
    } finally {
      this.#release();
    }
  }

  async closes(providerSymbol: string, days: number, adjustment: "splits" | "dividends" = "splits"): Promise<ClosePoint[]> {
    if (!Number.isInteger(days) || days < 1) throw new Error(`closes: days must be a positive integer, got ${days}`);
    await this.#acquire();
    try {
      const periods = await this.#fetchPeriods(providerSymbol, days + 1, adjustment);
      return toCloses(providerSymbol, periods, this.#now()).slice(-days);
    } finally {
      this.#release();
    }
  }

  async close(): Promise<void> {
    const client = this.#client;
    this.#client = null;
    if (client) await client.end();
  }

  #getClient(): TvClient {
    if (this.#client === null) this.#client = new tv.Client();
    return this.#client;
  }

  #fetchPeriods(providerSymbol: string, range: number, adjustment: "splits" | "dividends" = "splits"): Promise<TvPeriod[]> {
    const chart = new (this.#getClient().Session.Chart)();

    return new Promise<TvPeriod[]>((resolve, reject) => {
      let settled = false;
      let quietTimer: ReturnType<typeof setTimeout> | null = null;

      const finish = (error: Error | null): void => {
        if (settled) return;
        settled = true;
        clearTimeout(hardTimer);
        if (quietTimer) clearTimeout(quietTimer);
        const periods = chart.periods;
        try {
          chart.delete();
        } catch {
          // The session may already be gone after a server-side error.
        }
        if (error) reject(error);
        else resolve(periods);
      };

      const hardTimer = setTimeout(() => {
        const count = chart.periods.length;
        if (count > 0) finish(null);
        else finish(new Error(`${providerSymbol}: no history received within ${this.#historyTimeoutMs} ms`));
      }, this.#historyTimeoutMs);

      chart.onError((...errors) => {
        finish(new Error(`${providerSymbol}: ${errors.map(String).join(" ")}`));
      });

      chart.onUpdate(() => {
        if (chart.periods.length >= range) {
          finish(null);
          return;
        }
        // Shorter histories (recent listings) never reach `range`; accept them once
        // the stream has gone quiet instead of waiting for the hard timeout.
        if (quietTimer) clearTimeout(quietTimer);
        quietTimer = setTimeout(() => finish(null), 1_500);
      });

      chart.setMarket(providerSymbol, { timeframe: "D", range, adjustment });
    });
  }

  async #acquire(): Promise<void> {
    if (this.#active < this.#concurrency) {
      this.#active += 1;
      return;
    }
    await new Promise<void>((resolve) => this.#queue.push(resolve));
    this.#active += 1;
  }

  #release(): void {
    this.#active -= 1;
    const next = this.#queue.shift();
    if (next) next();
  }
}
