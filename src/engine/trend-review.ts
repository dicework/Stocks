/**
 * The AIs on the Trends tab, always on request: a review of one company held for
 * months, who that company is connected to (connections.ts), and a weekly summary of
 * what changed across the themes.
 *
 * All follow the rules of the short-term review (deep-analysis.ts): the AI gets the
 * numbers as final, searches for what numbers cannot show, and names a source for
 * every point, which code checks against the pages its searches returned. A serious
 * problem, an insider finding or a "Get out if" point that came true counts only when
 * its source passed that check.
 * An AI never sets a score, a label, a size or a stop; code does, from its answers.
 * When both Claude and Codex reviewed a company, `combinedSignals` puts them together.
 */

import { type AiName, aiOf } from "../data/ai.ts";
import type { CompanyFacts, Headline } from "../data/types.ts";
import type { CompanyScore, PriceFacts } from "./company-score.ts";
import { type AnalystOptions, type ClaimedPoint, normalizeUrl, oneOf, POINT_LIST, pointArray, type SourcedPoint, sourceChecker, stringArray } from "./deep-analysis.ts";
import { type ConnectionMap, type ConnectionsInput, findConnections } from "./connections.ts";
import { FACT_RULES } from "./fact-rules.ts";
import type { ThemeStage } from "./theme-stage.ts";

/** What insiders and big funds have been doing with the shares. */
export type InsiderActivity = "net_buying" | "mixed_or_routine" | "heavy_selling" | "not_found";

const INSIDER_ACTIVITY = ["net_buying", "mixed_or_routine", "heavy_selling", "not_found"] as const;
const VERDICTS = ["favours_it", "neutral", "argues_against"] as const;
const OUTLOOKS = ["speeding_up", "steady", "slowing", "uncertain"] as const;

const POINT_STATUS = ["happened", "not_happened", "cannot_tell"] as const;
/** More than three and nobody remembers them. */
const MAX_BREAKERS = 3;

/** The whole review in four plain sentences, for a reader in a hurry. */
export interface InShort {
  whatItDoes: string;
  whyYes: string;
  whyNot: string;
  watch: string;
}

/** What a review found about a "Get out if" point of the review before it. */
export interface BreakerCheck {
  text: string;
  status: (typeof POINT_STATUS)[number];
  note: SourcedPoint;
}

export interface CompanyReview {
  /** Who made it; absent on reviews saved before Codex was added, which are Claude's (see aiOf). */
  ai?: AiName;
  /** Null on reviews saved before 2026-12-24. */
  inShort: InShort | null;
  verdict: (typeof VERDICTS)[number];
  outlook: (typeof OUTLOOKS)[number];
  positives: SourcedPoint[];
  risks: SourcedPoint[];
  upcoming: SourcedPoint[];
  /** Problems bad enough to stay away or sell; empty when none were found. */
  seriousProblems: SourcedPoint[];
  /** "not_found" also when the AI named an activity but its source did not check out. */
  insiders: InsiderActivity;
  insiderNote: SourcedPoint | null;
  /** What would prove the idea wrong; the next review checks each of them. */
  breakers: string[];
  /** The points of the review before, checked by this one. */
  breakerChecks: BreakerCheck[];
  summary: string;
  searchQueries: string[];
  pagesFound: number;
  /** Points whose source is a page the review never saw. */
  unverifiedCount: number;
  model: string;
  analyzedAt: number;
}

export interface SavedCompanyReview {
  symbol: string;
  review: CompanyReview;
}

export interface WeeklySummary {
  /** Who wrote it; absent on older ones, which are Claude's. */
  ai?: AiName;
  headline: string;
  /** What changed, theme by theme. */
  changes: SourcedPoint[];
  /** What to watch next week. */
  watch: SourcedPoint[];
  summary: string;
  searchQueries: string[];
  pagesFound: number;
  unverifiedCount: number;
  model: string;
  /** The session the numbers describe. */
  asOfDate: string;
  writtenAt: number;
}

/** A point rests on a page only when code found that page among the ones the AI saw. */
const backed = (p: SourcedPoint): boolean => p.check === "search" || p.check === "headline";

/** What a review adds to the rules: whether it argues against the company, and what it could prove. */
export function reviewSignals(review: CompanyReview): { insiders: InsiderActivity; againstIt: boolean; seriousProblem: string | null; cameTrue: string | null } {
  const happened = review.breakerChecks.filter((b) => b.status === "happened");
  return {
    insiders: review.insiders,
    againstIt: review.verdict === "argues_against" || review.seriousProblems.length > 0 || happened.length > 0,
    seriousProblem: review.seriousProblems.find(backed)?.text ?? null,
    cameTrue: happened.find((b) => backed(b.note))?.text ?? null,
  };
}

/** From calm to alarming; what no source tells is left out. */
const INSIDERS_BY_WORRY = ["net_buying", "mixed_or_routine", "heavy_selling"] as const;

/** What the reviews that still count add up to. */
export interface CombinedSignals {
  /** The more worrying finding when they differ: it earns points, so the careful one wins. */
  insiders: InsiderActivity;
  againstIt: boolean;
  /** Whose review argues against the company. */
  against: AiName[];
  seriousProblem: string | null;
  cameTrue: string | null;
}

/** Puts the reviews together: a warning from either AI counts as much as one from both. Null without a review. */
export function combinedSignals(reviews: readonly CompanyReview[]): CombinedSignals | null {
  if (reviews.length === 0) return null;
  const all = reviews.map((r) => ({ ai: aiOf(r), ...reviewSignals(r) }));
  const against = all.filter((s) => s.againstIt).map((s) => s.ai);
  return {
    insiders: INSIDERS_BY_WORRY.filter((kind) => all.some((s) => s.insiders === kind)).at(-1) ?? "not_found",
    againstIt: against.length > 0,
    against,
    seriousProblem: all.find((s) => s.seriousProblem !== null)?.seriousProblem ?? null,
    cameTrue: all.find((s) => s.cameTrue !== null)?.cameTrue ?? null,
  };
}

/**
 * The "Get out if" points the next review must check: the newest ones, and any that had
 * come true, so a new list cannot quietly drop it. With reviews from both AIs, each of
 * them checks the points of both.
 */
export function pointsToCheck(reviews: readonly CompanyReview[]): string[] {
  return [...new Set(reviews.flatMap((r) => [...r.breakerChecks.filter((b) => b.status === "happened").map((b) => b.text), ...r.breakers]))];
}

/** A saved review in today's shape: older ones have no short version and checked no earlier points. */
export function currentShape(saved: SavedCompanyReview): SavedCompanyReview {
  return { ...saved, review: { ...saved.review, inShort: saved.review.inShort ?? null, breakerChecks: saved.review.breakerChecks ?? [] } };
}

const REVIEW_PROMPT = `You review one company for a private research tool that follows long-term trends in US-listed technology, energy, defence and health stocks. Positions are held for roughly 3 to 12 months.

A deterministic engine has scored the company from reported figures and prices and applied fixed rules. The person using the tool asked you for the part numbers cannot show. They are not a professional trader.

${FACT_RULES}

Work in this order:
0. When earlier_get_out_points is not empty, check those first: these are the reasons to sell that the last review wrote down, and nobody else checks them.
1. Research what has happened to the company in roughly the last three months: results and guidance, large orders or lost customers, competitors, share offerings, regulatory or legal trouble, accounting questions, management changes. Then look for insider trades (Form 4 filings) and changes in big funds' holdings.
2. Make the case that its growth will last another year.
3. Then argue against it as hard as you honestly can. Assume the shares fall by a third in the next six months and ask what the most likely reason would be. Fast growth in a cyclical business, one customer behind most of the sales, and a price that needs perfection are typical ones.
4. Weigh the two.

Judging guidance:
- "favours_it" means the news gives a reason to trust the growth, not merely that nothing is wrong. "argues_against" means you found something specific that makes owning it unattractive now. "neutral" is for balanced or thin evidence.
- serious_problems is only for things that would make a careful owner sell or stay away whatever the price: fraud or accounting doubts, a failed key product or trial, loss of a main customer, a large share sale or debt trouble, a ban or criminal case, an agreed takeover that pins the price. Ordinary risks, a falling price and analyst opinions do not belong there. Leave it empty when there is none.
- insider_activity: "net_buying" when insiders bought shares in the open market or big funds clearly added; "mixed_or_routine" for small, pre-planned or tax-related sales and mixed changes; "heavy_selling" for unusually large sales by several insiders or a clear exit by major funds; "not_found" when no source says. Name the source in insider_note, or leave insider_note empty when not found.
- breakers: at most three, the most important first. Each one alone must be a good enough reason to sell, not just a small disappointment, and must be something a later review can check: a number, an event, a date. Keep an earlier point word for word unless it no longer fits.
- earlier_points: answer for every number in earlier_get_out_points. "happened" only when a page you found now shows it is true; name that page, not "data". "not_happened" when a page or the figures show it is not true. "cannot_tell" when the figures are not out yet or you found nothing; say which.
- in_short is what most readers will read, and often the only thing. The reader is not a trader and English is not their first language. Use everyday words and one sentence of at most 20 words for each part, with at most one number. No trading terms, and explain a product's name the first time ("Dupixent, its eczema drug"). why_yes and why_not restate the strongest point of each side; why_not must be the real worry, not a polite one.

You do not choose a score, a label, a position size or a stop; the tool's rules do. You are not giving personal investment advice. Write in plain language, and restate in the summary only points you listed with a source.`;

const SUMMARY_PROMPT = `You write the weekly one-page summary for a private research tool that follows eight long-term themes in US-listed stocks. The reader is not a professional trader and wants to understand where things are heading.

A deterministic engine has already worked out each theme's stage and each company's label from reported figures and prices. You receive the results as JSON.

${FACT_RULES}

Use the searches to find out why the biggest changes happened, in roughly the last seven days, starting with the themes that changed stage and those that moved most. Then write:
- headline: one plain sentence with the most important change of the week.
- changes: three to eight points, each naming the theme or company it is about, saying what changed and, when a source tells, why.
- watch: up to five scheduled or likely events in the coming two weeks that matter to these themes.
- summary: a short paragraph in plain language, restating only points you listed. Say so when little happened.

Do not tell the reader to buy or sell anything, and do not predict prices.`;

const TEXT_LIST = (description: string) => ({ type: "array", items: { type: "string" }, description });

const REVIEW_SCHEMA = {
  type: "object",
  properties: {
    in_short: {
      type: "object",
      properties: {
        what_it_does: { type: "string", description: "What the company sells and to whom." },
        why_yes: { type: "string", description: "The best reason to own it." },
        why_not: { type: "string", description: "The biggest worry." },
        watch: { type: "string", description: "The one thing to watch next, and when." },
      },
      required: ["what_it_does", "why_yes", "why_not", "watch"],
      additionalProperties: false,
    },
    earlier_points: {
      type: "array",
      description: "One answer for each of earlier_get_out_points; empty when there are none.",
      items: {
        type: "object",
        properties: {
          number: { type: "integer", description: "The point's number." },
          status: { type: "string", enum: POINT_STATUS },
          text: { type: "string", description: "One short sentence: what you found." },
          source: { type: "string", description: 'The exact URL it came from, or "data" if it comes from the JSON you were given.' },
        },
        required: ["number", "status", "text", "source"],
        additionalProperties: false,
      },
    },
    verdict: { type: "string", enum: VERDICTS },
    outlook: { type: "string", enum: OUTLOOKS, description: "Where sales growth is heading over the next year." },
    positives: POINT_LIST("Concrete reasons the growth can last."),
    risks: POINT_LIST("Concrete risks over the next 3 to 12 months."),
    upcoming: POINT_LIST("Scheduled events in the next few months: earnings, launches, rulings."),
    serious_problems: POINT_LIST("Only problems that would make a careful owner sell or stay away. Usually empty."),
    insider_activity: { type: "string", enum: INSIDER_ACTIVITY },
    insider_note: POINT_LIST("One point saying what insiders or big funds did, with its source; empty when not found."),
    breakers: TEXT_LIST("At most three observable events that would each be reason enough to sell."),
    summary: { type: "string", description: "Two to four plain sentences." },
  },
  required: ["in_short", "earlier_points", "verdict", "outlook", "positives", "risks", "upcoming", "serious_problems", "insider_activity", "insider_note", "breakers", "summary"],
  additionalProperties: false,
};

const SUMMARY_SCHEMA = {
  type: "object",
  properties: {
    headline: { type: "string" },
    changes: POINT_LIST("What changed this week, the most important first."),
    watch: POINT_LIST("What to watch in the coming two weeks."),
    summary: { type: "string", description: "One short paragraph." },
  },
  required: ["headline", "changes", "watch", "summary"],
  additionalProperties: false,
};

const round = (x: number | null, dp = 1): number | null => (x === null ? null : Number(x.toFixed(dp)));
const day = (ms: number | null): string | null => (ms === null ? null : new Date(ms).toISOString().slice(0, 10));

export interface CompanyReviewInput {
  facts: CompanyFacts;
  price: PriceFacts | null;
  score: CompanyScore;
  label: string;
  reasons: readonly string[];
  theme: { name: string; stage: ThemeStage } | null;
  headlines: readonly Headline[];
  /** The "Get out if" points of the review before; see pointsToCheck. */
  earlierPoints: readonly string[];
  dataAsOfDate: string;
  reviewDate: string;
}

/** The JSON a company review is asked about. */
export function companyPayload(input: CompanyReviewInput): Record<string, unknown> {
  const { facts: f, price: p, score, theme } = input;
  return {
    data_as_of_date: input.dataAsOfDate,
    review_date: input.reviewDate,
    ticker: f.symbol,
    company: f.name,
    industry: f.industry,
    first_offered_to_public: day(f.listedDate),
    theme: theme === null ? null : { name: theme.name, stage: theme.stage.stage, why: theme.stage.reason },
    engine: {
      label: input.label,
      reasons: input.reasons,
      score_out_of_100: round(score.total),
      points_not_checked_yet: round(score.unchecked),
      parts: score.parts.map((x) => ({ part: x.label, points: round(x.points), of: round(x.max), why: x.detail })),
    },
    figures: {
      market_cap_usd: f.marketCap,
      sales_last_12_months_usd: f.revenueTtm,
      sales_growth_last_quarter_pct: round(f.salesGrowthQuarterPct),
      sales_growth_quarter_before_pct: round(f.salesGrowthPriorQuarterPct),
      gross_margin_pct: round(f.grossMarginPct),
      operating_margin_pct: round(f.operatingMarginPct),
      cash_usd: f.cash,
      net_debt_usd: f.netDebt,
      free_cash_flow_last_12_months_usd: f.freeCashFlowTtm,
      share_count_growth_last_year_or_quarter_pct: round(f.shareCountGrowthPct),
      last_earnings_date: day(f.lastEarningsDate),
      next_earnings_date: day(f.earningsDate),
    },
    price:
      p === null
        ? null
        : {
            close_usd: p.close,
            pct_from_200d_average: round(p.aboveSma200Pct),
            pct_from_52w_high: round(p.fromHighPct),
            points_ahead_of_market_6_months: round(p.excessLongPct),
            points_ahead_of_market_3_months: round(p.excessShortPct),
          },
    earlier_get_out_points: input.earlierPoints.map((text, i) => ({ number: i + 1, text })),
    recent_headlines: input.headlines.map((h) => ({ date: day(h.published), source: h.source, title: h.title, url: h.url })),
  };
}

const text = (value: unknown, field: string): string => {
  if (typeof value !== "string" || value.trim() === "") throw new Error(`the review's ${field} is empty`);
  return value.trim();
};

const asObject = (value: unknown): Record<string, unknown> => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error("the review is not an object");
  return value as Record<string, unknown>;
};

/** The answer for every earlier point. One it skipped counts as not checked, never as fine. */
function breakerChecks(value: unknown, earlier: readonly string[], checked: (p: ClaimedPoint) => SourcedPoint): BreakerCheck[] {
  const notes = pointArray(value, "earlier_points");
  const answers = (value as Array<Record<string, unknown>>).map((o, i) => ({ number: o.number, status: oneOf(o.status, POINT_STATUS, "earlier_points"), note: notes[i] as ClaimedPoint }));
  return earlier.map((point, i) => {
    const answer = answers.find((a) => a.number === i + 1);
    return answer === undefined
      ? { text: point, status: "cannot_tell", note: { text: "No answer was given for this one", source: "data", check: "data" } }
      : { text: point, status: answer.status, note: checked(answer.note) };
  });
}

export interface TrendAnalystOptions extends AnalystOptions {
  /** Searches for a company's connections, which run beside its review. */
  connectionSearches: number;
}

/** One AI's jobs on the Trends tab. */
export class TrendAnalyst {
  readonly #options: TrendAnalystOptions;

  constructor(options: TrendAnalystOptions) {
    this.#options = options;
  }

  async review(input: CompanyReviewInput): Promise<CompanyReview> {
    const { ai, ask, model, effort, maxWebSearches } = this.#options;
    const payload = { ...companyPayload(input), max_web_searches: maxWebSearches };
    const answer = await ask({
      system: REVIEW_PROMPT,
      prompt: `Review this company.\n\n${JSON.stringify(payload, null, 2)}`,
      schema: REVIEW_SCHEMA,
      model,
      effort,
      maxWebSearches,
    });
    const o = asObject(answer.output);
    const checked = sourceChecker(answer, input.headlines);
    const points = (field: string): SourcedPoint[] => pointArray(o[field], field).map((p: ClaimedPoint) => checked(p));
    const positives = points("positives");
    const risks = points("risks");
    const upcoming = points("upcoming");
    const seriousProblems = points("serious_problems");
    const insiderNote = points("insider_note")[0] ?? null;
    const claimed = oneOf(o.insider_activity, INSIDER_ACTIVITY, "insider_activity");
    const checks = breakerChecks(o.earlier_points, input.earlierPoints, checked);
    const claims = checks.filter((b) => b.status !== "cannot_tell").map((b) => b.note);
    const all = [...positives, ...risks, ...upcoming, ...seriousProblems, ...claims, ...(insiderNote === null ? [] : [insiderNote])];
    const short = asObject(o.in_short);
    return {
      ai,
      inShort: { whatItDoes: text(short.what_it_does, "what_it_does"), whyYes: text(short.why_yes, "why_yes"), whyNot: text(short.why_not, "why_not"), watch: text(short.watch, "watch") },
      verdict: oneOf(o.verdict, VERDICTS, "verdict"),
      outlook: oneOf(o.outlook, OUTLOOKS, "outlook"),
      positives,
      risks,
      upcoming,
      seriousProblems,
      // It earns points, so an unproven claim must not count.
      insiders: insiderNote !== null && backed(insiderNote) ? claimed : "not_found",
      insiderNote,
      breakers: stringArray(o.breakers, "breakers").slice(0, MAX_BREAKERS),
      breakerChecks: checks,
      summary: text(o.summary, "summary"),
      searchQueries: [...answer.queries],
      pagesFound: new Set(answer.pages.map(normalizeUrl)).size,
      unverifiedCount: all.filter((p) => p.check === "unverified").length,
      model: answer.model,
      analyzedAt: Date.now(),
    };
  }

  connections(input: ConnectionsInput): Promise<ConnectionMap> {
    return findConnections({ ...this.#options, maxWebSearches: this.#options.connectionSearches }, input);
  }

  async weekly(payload: Record<string, unknown>, asOfDate: string): Promise<WeeklySummary> {
    const { ai, ask, model, effort } = this.#options;
    // Eight themes need more looking up than one company.
    const maxWebSearches = Math.min(10, this.#options.maxWebSearches + 3);
    const answer = await ask({
      system: SUMMARY_PROMPT,
      prompt: `Write this week's summary.\n\n${JSON.stringify({ ...payload, max_web_searches: maxWebSearches }, null, 2)}`,
      schema: SUMMARY_SCHEMA,
      model,
      effort,
      maxWebSearches,
    });
    const o = asObject(answer.output);
    const checked = sourceChecker(answer, []);
    const changes = pointArray(o.changes, "changes").map((p) => checked(p));
    const watch = pointArray(o.watch, "watch").map((p) => checked(p));
    return {
      ai,
      headline: text(o.headline, "headline"),
      changes,
      watch,
      summary: text(o.summary, "summary"),
      searchQueries: [...answer.queries],
      pagesFound: new Set(answer.pages.map(normalizeUrl)).size,
      unverifiedCount: [...changes, ...watch].filter((p) => p.check === "unverified").length,
      model: answer.model,
      asOfDate,
      writtenAt: Date.now(),
    };
  }
}
