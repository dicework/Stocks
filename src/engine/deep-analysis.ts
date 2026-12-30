/**
 * Deep analysis: an AI (Claude, Codex, or each of them) reviews one stock from the scan, on request.
 *
 * It never runs automatically. The dashboard has a button per stock, because each
 * review uses up part of the owner's plan (web search plus a long reasoning pass)
 * and is only worth it for a stock the owner is actually considering. Both AIs get the
 * same question and their answers go through the same checks; see data/ai.ts.
 *
 * What an AI adds here is context the numbers cannot carry: recent news, guidance,
 * what the market is currently worried about. So it gets web search, and it is told
 * NOT to redo arithmetic the engine has already done. It also has to argue against
 * each idea before judging it; a model asked only for the bull case will find one.
 *
 * Guarding against invented facts is done in two layers. The prompt forbids
 * events from memory and demands a source for every point. Then code checks each
 * cited URL against the pages this review's searches actually returned and the
 * headlines it was given; a point citing anything else is marked unverified, so a
 * misremembered or made-up story shows up as such instead of reading as news.
 * A third check comes afterwards (pipeline/check-sources.ts, `withPageChecks`):
 * it reads the cited page and sees whether it states the point.
 *
 * It does not size positions, place stops or decide trades. Its verdict is shown
 * next to the deterministic plan, never in place of it.
 */

import type { AiEffort, AiName, AskAi } from "../data/ai.ts";
import type { Fundamentals, Headline } from "../data/types.ts";
import type { PageCheck } from "./source-check.ts";
import type { TechnicalResult } from "./technical.ts";

/** A point from the review with the source it claims. */
export interface ClaimedPoint {
  text: string;
  /** A URL, or "data" for a point taken from the engine's own JSON. */
  source: string;
}

export interface SourcedPoint extends ClaimedPoint {
  /**
   * "data": from the engine's numbers. "search": a page this review's searches
   * returned. "headline": one of the headlines it was given (title only).
   * "unverified": a URL the review never saw, so possibly misremembered or invented.
   */
  check: "data" | "search" | "headline" | "unverified";
  /**
   * Whether the cited page says it, for a "search" or "headline" point; see source-check.ts.
   * Absent on reviews saved before pages were checked, and on "data" and "unverified" points.
   */
  page?: PageCheck;
}

export interface DeepAnalysis {
  /** Who made it; absent on reviews saved before Codex was added, which are Claude's (see aiOf). */
  ai?: AiName;
  verdict: "supports_trade" | "neutral" | "argues_against";
  conviction: 1 | 2 | 3 | 4 | 5;
  businessQuality: "strong" | "adequate" | "weak";
  growthOutlook: "accelerating" | "steady" | "slowing" | "uncertain";
  valuation: "cheap" | "reasonable" | "stretched" | "extreme";
  catalysts: SourcedPoint[];
  risks: SourcedPoint[];
  upcomingEvents: SourcedPoint[];
  thesisBreakers: string[];
  summary: string;
  /**
   * True for a review worth singling out: it supports the trade with at least the
   * configured conviction, at least one positive rests on a page its searches
   * returned, not one point cites a source it never saw, and not one cited page
   * was found not to state its point.
   */
  standout: boolean;
  /** What the review searched for, in order. */
  searchQueries: string[];
  /** Distinct pages the searches returned. */
  pagesFound: number;
  /** Points whose source is a URL the review never saw. */
  unverifiedCount: number;
  /** Points whose cited page was read and found not to state them (see withPageChecks); absent on older reviews. */
  unconfirmedCount?: number;
  model: string;
  /** What the review's tokens would cost at list prices; null when the program does not say. Nothing is charged for it: it runs on the owner's plan. */
  costUsd: number | null;
  webSearches: number;
  analyzedAt: number;
}

export interface DeepAnalysisInput {
  technical: TechnicalResult;
  fundamentals: Fundamentals;
  /** The engine's current call and why, so the review knows what it is weighing in on. */
  decision: { status: "ready" | "watch" | "avoid"; reasons: string[] };
  plan: {
    entry: number;
    maxEntry: number;
    stop: number;
    stopBasis: string;
    target1: number;
    target2: number;
    rewardToRisk1: number;
  } | null;
  market: { symbol: string; regime: "healthy" | "defensive"; pctFromSma: number; smaPeriod: number };
  /** Recent headlines about the stock, already filtered for relevance and age. */
  headlines: Headline[];
  /** New York date of the completed session the numbers describe. */
  dataAsOfDate: string;
  /** New York date of the review itself; news up to this day counts. */
  reviewDate: string;
}

/** Which AI answers, how it is asked, and how it was set up in its panel. */
export interface AnalystOptions {
  ai: AiName;
  /** How it is asked; tests pass a stand-in. */
  ask: AskAi;
  model: string;
  effort: AiEffort;
  maxWebSearches: number;
}

export interface DeepAnalysisOptions extends AnalystOptions {
  /** See AiSettings.standoutMinConviction. */
  standoutMinConviction: number;
}

export const POINT_LIST = (description: string) => ({
  type: "array",
  description,
  items: {
    type: "object",
    properties: {
      text: { type: "string", description: "One short sentence." },
      source: {
        type: "string",
        description:
          'The exact URL of the search result or headline this came from, copied character for character, or "data" if it comes from the JSON you were given.',
      },
    },
    required: ["text", "source"],
    additionalProperties: false,
  },
});

const REVIEW_SCHEMA = {
  type: "object",
  properties: {
    verdict: {
      type: "string",
      enum: ["supports_trade", "neutral", "argues_against"],
      description: "Whether the business and news context supports taking the technical setup.",
    },
    conviction: {
      type: "integer",
      enum: [1, 2, 3, 4, 5],
      description: "How strongly the evidence points to the verdict. 1 = barely, 5 = overwhelmingly.",
    },
    business_quality: { type: "string", enum: ["strong", "adequate", "weak"] },
    growth_outlook: { type: "string", enum: ["accelerating", "steady", "slowing", "uncertain"] },
    valuation: { type: "string", enum: ["cheap", "reasonable", "stretched", "extreme"] },
    catalysts: POINT_LIST("Concrete positive drivers."),
    risks: POINT_LIST("Concrete risks to the position over the next few weeks."),
    upcoming_events: POINT_LIST("Scheduled events inside the holding window: earnings, product launches, rulings."),
    thesis_breakers: {
      type: "array",
      items: { type: "string" },
      description: "Observable events that would prove the idea wrong and should trigger an exit.",
    },
    summary: {
      type: "string",
      description: "Two or three plain sentences a non-professional can act on, restating only points listed above.",
    },
  },
  required: [
    "verdict",
    "conviction",
    "business_quality",
    "growth_outlook",
    "valuation",
    "catalysts",
    "risks",
    "upcoming_events",
    "thesis_breakers",
    "summary",
  ],
  additionalProperties: false,
};

const SYSTEM_PROMPT = `You are the final-stage analyst in a systematic swing-trading research tool for US growth stocks.

Earlier stages have already done the quantitative work. A deterministic engine has screened the market, checked growth estimates and trend rules, scored the stock's chart, and made a call: "ready" (on the buy list, with an entry, stop and target from a risk engine), "watch" (a good stock at the wrong moment) or "avoid" (it failed a rule). A person has picked this stock from that list and asked for your review. You receive the engine's results as JSON. Treat every number in that JSON as correct and final: do not recompute indicators and do not second-guess the arithmetic.

The numbers describe the close on data_as_of_date. The review happens on review_date, which can be a day or more later. News up to review_date counts, and anything since data_as_of_date matters most, because the plan's prices were set before it.

Your job is the part numbers cannot do: judge whether the business and its current news flow support taking this stock's technical setup over the next one to six weeks, whatever the engine's call was.

Rules on facts, which matter more than anything else here:
- Every event you mention must come from this review: a web search result you retrieved now, or an item in recent_headlines. Your memory of the company may be months out of date, so never present a remembered event as current, and never guess a date, a figure or a quote.
- Every catalyst, risk and upcoming event names its source: the exact URL of the search result or headline it came from, copied character for character, or "data" when it comes from the JSON. Sources are checked automatically against the pages your searches returned; anything else is marked unverified.
- A headline's title is all you know about it. Do not claim more than the title says unless a search result confirms it.
- If searching finds nothing material, say so. An empty list is a correct answer; a padded or invented one is a failure.
- next_earnings_date in the JSON is the scheduled date. If a source gives a different date, report the conflict and cite that source.

Work in this order:
1. Research. Read recent_headlines, then use web search for what has happened to this company in roughly the 30 days up to review_date: earnings results and guidance, analyst revisions, major contracts or product news, regulatory or legal developments, management changes, and anything moving the sector. Prefer primary sources and established financial press. Keep it brief; a few searches are usually enough, and max_web_searches in the JSON is the most you may make.
2. Build the case for the trade from the data and the news.
3. Then argue against it as hard as you honestly can. Assume the trade will lose money and ask what the most likely reason would be. This step is not optional: stocks people ask about are usually ones that already look good, so the bull case is easy to find and the bear case is where your value lies.
4. Weigh the two and decide.

Judging guidance:
- "supports_trade" means the context gives a reason to trust the setup, not merely that nothing is wrong.
- "argues_against" means you found something specific that makes the setup unattractive now: an imminent binary event, a recent guidance cut, an agreed takeover that pins the price, a share sale, a fraud or accounting question, a valuation so extreme the next disappointment would be severe, or news that explains the price action in a way that undermines the pattern.
- "neutral" is for genuinely balanced or thin evidence. Do not use it to avoid a call.
- Conviction reflects the strength of the evidence, not how exciting the story is. Little evidence found means low conviction.
- Thesis breakers must be observable and specific, using levels from the JSON where they fit ("closes below the 50-day average on heavy volume", "guidance cut at the November report"), not vague ("market turns").
- An earnings report inside the holding window is always an upcoming event and usually a risk.

You do not choose position size, entry, stop or target; the risk engine owns those and they are not yours to change. You are not giving personal investment advice; you are one input to a research dashboard that a person reviews before deciding anything.

Finish by returning the structured review exactly once, after your research. Write the summary in plain language for someone who is not a professional trader, restating only points you listed with a source.`;

export class DeepAnalyst {
  readonly #options: DeepAnalysisOptions;

  constructor(options: DeepAnalysisOptions) {
    this.#options = options;
  }

  async analyze(input: DeepAnalysisInput): Promise<DeepAnalysis> {
    const { ai, ask, model, effort, maxWebSearches, standoutMinConviction } = this.#options;
    const payload = { ...buildReviewPayload(input), max_web_searches: maxWebSearches };
    const answer = await ask({
      system: SYSTEM_PROMPT,
      prompt: `Analyse this candidate.\n\n${JSON.stringify(payload, null, 2)}`,
      schema: REVIEW_SCHEMA,
      model,
      effort,
      maxWebSearches,
    });
    return {
      ai,
      ...groundSubmission(parseSubmission(answer.output), answer, input.headlines, standoutMinConviction),
      model: answer.model,
      costUsd: answer.listPriceUsd,
      webSearches: answer.queries.length,
      analyzedAt: Date.now(),
    };
  }
}

const NY_DATE = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" });

const round = (x: number | null, dp = 2): number | null => (x === null ? null : Number(x.toFixed(dp)));

/**
 * The JSON an AI reviews. Field names carry their units and periods, taken from
 * the snapshot itself, so a changed lookback can never leave a stale label.
 */
export function buildReviewPayload(input: DeepAnalysisInput): Record<string, unknown> {
  const { technical, fundamentals: f, decision, plan, market, headlines } = input;
  const s = technical.snapshot;
  const { fast, mid, slow } = s.smaPeriods;
  const lb = s.lookbacks;
  return {
    data_as_of_date: input.dataAsOfDate,
    review_date: input.reviewDate,
    ticker: f.symbol,
    company: f.name,
    exchange: f.exchange,
    sector: f.sector,
    industry: f.industry,
    engine_decision: { call: decision.status, reasons: decision.reasons },
    market: {
      index: market.symbol,
      regime: market.regime,
      [`index_pct_from_${market.smaPeriod}d_avg`]: round(market.pctFromSma, 1),
    },
    technical_engine: {
      score_out_of_100: round(technical.score, 1),
      detected_setup: technical.setup.type,
      setup_description: technical.setup.description,
      factors: technical.factors.map((x) => ({ factor: x.label, points: round(x.contribution, 1), evidence: x.detail })),
      close_usd: s.close,
      [`sma_${fast}d_usd`]: round(s.smaFast),
      [`sma_${mid}d_usd`]: round(s.smaMid),
      [`sma_${slow}d_usd`]: round(s.smaSlow),
      [`rsi_${lb.rsi}`]: round(s.rsi, 1),
      [`average_daily_range_${lb.atr}d_pct`]: round(s.atrPct),
      [`volume_vs_prior_${lb.relativeVolume}d_avg`]: round(s.relativeVolume),
      [`return_${lb.momentum}d_pct`]: round(s.returnPct, 1),
      [`return_${lb.shortMomentum}d_pct`]: round(s.shortReturnPct, 1),
      [`excess_return_vs_market_${lb.momentum}d_pct`]: round(s.relativeStrengthPct, 1),
      pct_from_52w_high: round(s.pctFrom52wHigh, 1),
      nearest_resistance_usd: round(s.resistance),
      nearest_support_usd: round(s.support),
    },
    fundamentals: {
      market_cap_usd: f.marketCap,
      eps_growth_this_fiscal_year_est_pct: round(f.epsGrowthFwdPct, 1),
      sales_growth_this_fiscal_year_est_pct: round(f.salesGrowthFwdPct, 1),
      last_reported_fiscal_year: f.fiscalYearReported,
      eps_growth_trailing_12m_pct: round(f.epsGrowthTtmPct, 1),
      sales_growth_trailing_12m_pct: round(f.salesGrowthTtmPct, 1),
      gross_margin_pct: round(f.grossMarginPct, 1),
      operating_margin_pct: round(f.operatingMarginPct, 1),
      net_margin_pct: round(f.netMarginPct, 1),
      return_on_equity_pct: round(f.returnOnEquityPct, 1),
      debt_to_equity: round(f.debtToEquity),
      free_cash_flow_usd: f.freeCashFlow,
      pe_trailing: round(f.peRatio, 1),
      pe_this_fiscal_year_est: round(f.forwardPeRatio, 1),
      mean_analyst_price_target_usd: round(f.priceTarget),
      next_earnings_date: f.earningsDate === null ? null : new Date(f.earningsDate).toISOString().slice(0, 10),
    },
    risk_engine_plan:
      plan === null
        ? null
        : {
            entry_usd: round(plan.entry),
            do_not_buy_above_usd: round(plan.maxEntry),
            stop_usd: round(plan.stop),
            stop_basis: plan.stopBasis,
            first_target_usd: round(plan.target1),
            stretch_target_usd: round(plan.target2),
            reward_to_risk: round(plan.rewardToRisk1),
          },
    recent_headlines: headlines.map((h) => ({ date: NY_DATE.format(h.published), source: h.source, title: h.title, url: h.url })),
  };
}

/** Normalises a URL for comparison: no scheme, fragment or trailing slash. Null if it is not a web URL. */
export function normalizeUrl(url: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url.trim());
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
  return `${parsed.host}${parsed.pathname.replace(/\/+$/, "")}${parsed.search}`;
}

/** What a review looked up: the searches it made and every page they returned. */
export interface Research {
  queries: readonly string[];
  pages: readonly string[];
}

/** Says where a claimed source really came from, given the pages a review's searches returned and the headlines it was given. */
export function sourceChecker(research: Research, headlines: readonly Headline[]): (point: ClaimedPoint) => SourcedPoint {
  const pages = new Set(research.pages.map(normalizeUrl).filter((u): u is string => u !== null));
  const given = new Set(headlines.map((h) => (h.url === null ? null : normalizeUrl(h.url))).filter((u): u is string => u !== null));
  const check = (source: string): SourcedPoint["check"] => {
    if (source.trim().toLowerCase() === "data") return "data";
    const url = normalizeUrl(source);
    if (url !== null && pages.has(url)) return "search";
    if (url !== null && given.has(url)) return "headline";
    return "unverified";
  };
  return (point) => ({ ...point, check: check(point.source) });
}

export type Submission = ReturnType<typeof parseSubmission>;

/** Checks every claimed source against what the review actually saw, and decides the Strong label. */
export function groundSubmission(
  submission: Submission,
  research: Research,
  headlines: readonly Headline[],
  standoutMinConviction: number,
): Omit<DeepAnalysis, "ai" | "model" | "costUsd" | "webSearches" | "analyzedAt"> {
  const checked = sourceChecker(research, headlines);
  const withChecks = (points: ClaimedPoint[]): SourcedPoint[] => points.map(checked);
  const catalysts = withChecks(submission.catalysts);
  const risks = withChecks(submission.risks);
  const upcomingEvents = withChecks(submission.upcomingEvents);
  const unverifiedCount = [...catalysts, ...risks, ...upcomingEvents].filter((p) => p.check === "unverified").length;
  return {
    ...submission,
    catalysts,
    risks,
    upcomingEvents,
    standout: isStandout({ ...submission, catalysts, unverifiedCount }, standoutMinConviction),
    searchQueries: [...research.queries],
    pagesFound: new Set(research.pages.map(normalizeUrl).filter((u) => u !== null)).size,
    unverifiedCount,
  };
}

function isStandout(
  review: Pick<DeepAnalysis, "verdict" | "conviction" | "catalysts" | "unverifiedCount" | "unconfirmedCount">,
  standoutMinConviction: number,
): boolean {
  return (
    review.verdict === "supports_trade" &&
    review.conviction >= standoutMinConviction &&
    review.unverifiedCount === 0 &&
    (review.unconfirmedCount ?? 0) === 0 &&
    review.catalysts.some((p) => p.check === "search")
  );
}

/**
 * The review with the result of reading each cited page attached, and the Strong
 * label worked out again: a page found not to state its point withholds it.
 *
 * `checks` has one entry per point in the order catalysts, risks, upcoming events;
 * null leaves a point as it is. Only "search" and "headline" points can carry a
 * check: "data" points cite no page and "unverified" ones already count against the
 * review. This can only take support away: it never changes the verdict.
 */
export function withPageChecks(review: DeepAnalysis, checks: ReadonlyArray<PageCheck | null>, standoutMinConviction: number): DeepAnalysis {
  const total = review.catalysts.length + review.risks.length + review.upcomingEvents.length;
  if (checks.length !== total) throw new Error(`withPageChecks: expected ${total} checks, got ${checks.length}`);
  let next = 0;
  const attach = (points: SourcedPoint[]): SourcedPoint[] =>
    points.map((p) => {
      const page = checks[next++];
      return page && (p.check === "search" || p.check === "headline") ? { ...p, page } : p;
    });
  const catalysts = attach(review.catalysts);
  const risks = attach(review.risks);
  const upcomingEvents = attach(review.upcomingEvents);
  const unconfirmedCount = [...catalysts, ...risks, ...upcomingEvents].filter((p) => p.page?.status === "not-confirmed").length;
  const checked = { ...review, catalysts, risks, upcomingEvents, unconfirmedCount };
  return { ...checked, standout: isStandout(checked, standoutMinConviction) };
}

export function stringArray(value: unknown, field: string): string[] {
  if (!Array.isArray(value) || !value.every((v) => typeof v === "string")) {
    throw new Error(`the review's ${field} must be an array of strings`);
  }
  return value;
}

export function pointArray(value: unknown, field: string): ClaimedPoint[] {
  if (!Array.isArray(value)) throw new Error(`the review's ${field} must be an array`);
  return value.map((item, i) => {
    const o = (typeof item === "object" && item !== null ? item : {}) as Record<string, unknown>;
    if (typeof o.text !== "string" || o.text.trim().length === 0 || typeof o.source !== "string") {
      throw new Error(`the review's ${field}[${i}] needs a text and a source`);
    }
    return { text: o.text.trim(), source: o.source.trim() };
  });
}

export function oneOf<T extends string | number>(value: unknown, allowed: readonly T[], field: string): T {
  if (!allowed.includes(value as T)) throw new Error(`the review's ${field} has unexpected value ${String(value)}`);
  return value as T;
}

/** Validates the answer. The AI's program checks it against the schema; this guards against anything slipping past that. */
export function parseSubmission(input: unknown) {
  if (typeof input !== "object" || input === null) throw new Error("the review is not an object");
  const o = input as Record<string, unknown>;
  if (typeof o.summary !== "string" || o.summary.trim().length === 0) {
    throw new Error("the review's summary is empty");
  }
  return {
    verdict: oneOf(o.verdict, ["supports_trade", "neutral", "argues_against"] as const, "verdict"),
    conviction: oneOf(o.conviction, [1, 2, 3, 4, 5] as const, "conviction"),
    businessQuality: oneOf(o.business_quality, ["strong", "adequate", "weak"] as const, "business_quality"),
    growthOutlook: oneOf(o.growth_outlook, ["accelerating", "steady", "slowing", "uncertain"] as const, "growth_outlook"),
    valuation: oneOf(o.valuation, ["cheap", "reasonable", "stretched", "extreme"] as const, "valuation"),
    catalysts: pointArray(o.catalysts, "catalysts"),
    risks: pointArray(o.risks, "risks"),
    upcomingEvents: pointArray(o.upcoming_events, "upcoming_events"),
    thesisBreakers: stringArray(o.thesis_breakers, "thesis_breakers"),
    summary: o.summary.trim(),
  };
}
