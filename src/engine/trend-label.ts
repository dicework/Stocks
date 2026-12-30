/**
 * Buy, Wait, Hold or Sell for one company on the Trends tab.
 *
 * Fixed rules, the same for every company. A stock the owner does not hold can be Buy
 * (every condition met), Wait (a decent company with a condition missing, and which
 * one) or Pass (its score is too low to be worth waiting for). One they hold is Hold,
 * or Sell when an exit rule is met. Without a current price it is "No data": nothing
 * is decided on a stale one.
 *
 * A review by Claude or Codex can take a Buy away and can raise a Sell when it found, on a page it
 * read, a serious problem or that an earlier "Get out if" point came true. It can never cause a Buy on its own: at most it earns the
 * points of the parts nobody had checked.
 */

import type { TrendsConfig } from "../config.ts";
import { AI_TITLES, type AiName } from "../data/ai.ts";
import type { CompanyFacts } from "../data/types.ts";
import type { PriceFacts } from "./company-score.ts";
import type { Stage } from "./theme-stage.ts";
import { STAGE_NAMES } from "./theme-stage.ts";

const DAY = 86_400_000;

export type TrendLabel = "buy" | "wait" | "pass" | "hold" | "sell" | "unknown";

export interface Condition {
  name: string;
  passed: boolean;
  detail: string;
}

export interface LabelInput {
  facts: CompanyFacts;
  price: PriceFacts | null;
  score: number;
  stage: Stage;
  /** What the reviews that still count concluded (see combinedSignals); null without one. */
  review: {
    againstIt: boolean;
    /** Whose review argues against it. */
    against: readonly AiName[];
    /** A serious problem whose source was found among the pages the review read. */
    seriousProblem: string | null;
    /** An earlier "Get out if" point that came true, with a source found the same way. */
    cameTrue: string | null;
  } | null;
  /**
   * The owner's open position. `stopHit` is the day the price reached the stop, if it
   * has. `stop` is null when it cannot be compared with today's prices (a stock split).
   */
  owned: { stop: number | null; stopHit: string | null } | null;
}

export interface LabelResult {
  label: TrendLabel;
  /** Why, the most important first. */
  reasons: string[];
  /** What a Buy needs, met or not. */
  conditions: Condition[];
  /** Things to know that do not change the label. */
  warnings: string[];
}

const capital = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);
const usd = (x: number): string => `$${x.toFixed(2)}`;
const date = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

/** Everything a Buy needs. Missing data fails its condition. */
export function buyConditions(input: LabelInput, config: TrendsConfig, now: number): Condition[] {
  const { price, facts, stage, score, review } = input;
  const above = price?.aboveSma200Pct ?? null;
  const days = facts.earningsDate === null ? null : (facts.earningsDate - now) / DAY;
  return [
    { name: `Score of ${config.buyScore} or more`, passed: score >= config.buyScore, detail: `the score is ${score.toFixed(0)}, and a Buy needs ${config.buyScore}` },
    { name: "Theme is Early or Growing", passed: stage === "early" || stage === "growing", detail: stage === "unknown" ? "too few companies in its theme have figures to judge it" : `its theme is ${STAGE_NAMES[stage]}` },
    {
      name: "Above its 200-day average price",
      passed: above !== null && above > 0,
      detail: above === null ? "it was listed too recently to have a 200-day average" : `the price is ${Math.abs(above).toFixed(0)}% ${above > 0 ? "above" : "below"} its 200-day average`,
    },
    {
      name: `Not more than ${config.maxAboveSma200Pct}% above it`,
      passed: above !== null && above <= config.maxAboveSma200Pct,
      detail:
        above === null
          ? "it was listed too recently to have a 200-day average"
          : above > config.maxAboveSma200Pct
            ? `the price has run up too far, ${above.toFixed(0)}% above its 200-day average (the limit is ${config.maxAboveSma200Pct}%)`
            : "the price has not run up too far",
    },
    {
      name: `No earnings report within ${config.minDaysToEarnings} days`,
      // A date in the past means the report is out and the next one is not scheduled yet.
      passed: days !== null && (days < 0 || days > config.minDaysToEarnings),
      detail: facts.earningsDate === null ? "the date of its next report is unknown" : (days as number) < 0 ? "its last report is already out" : `it reports on ${date(facts.earningsDate)}`,
    },
    {
      name: "Sales growth has not just dropped sharply",
      passed: !growthDropped(facts, config.exit),
      detail: growthDropped(facts, config.exit) ? growthDropText(facts) : "sales growth has not dropped sharply",
    },
    {
      name: "No warning from a news check",
      passed: review === null || !review.againstIt,
      detail: review === null ? "the news has not been checked yet: ask for a check before you act" : review.againstIt ? (review.seriousProblem ?? (review.cameTrue === null ? againstText(review.against) : cameTrueText(review.cameTrue))) : "the news check found nothing serious",
    },
  ];
}

/**
 * Whether sales growth dropped sharply in the last quarter: it is now weak, under half
 * of what it was, and down by a real amount. Fast growth settling to a slower but still
 * healthy rate is normal and does not count.
 */
export function growthDropped(facts: CompanyFacts, rules: TrendsConfig["exit"]): boolean {
  const now = facts.salesGrowthQuarterPct;
  const before = facts.salesGrowthPriorQuarterPct;
  if (now === null || before === null) return false;
  return now < rules.weakGrowthPct && now < before / 2 && before - now >= rules.minDropPts;
}

const growthDropText = (f: CompanyFacts): string =>
  `sales growth dropped sharply, from ${f.salesGrowthPriorQuarterPct?.toFixed(0)}% to ${f.salesGrowthQuarterPct?.toFixed(0)}% in one quarter`;

const againstText = (ais: readonly AiName[]): string => `${ais.map((ai) => `${AI_TITLES[ai]}'s`).join(" and ")} ${ais.length === 1 ? "review argues" : "reviews argue"} against it`;

const cameTrueText = (point: string): string => `a "Get out if" point came true: ${point.replace(/\.$/, "")}`;

/** Why a company held should be sold; empty while nothing says so. */
export function exitReasons(input: LabelInput, config: TrendsConfig): string[] {
  const { price, facts, owned, review } = input;
  const reasons: string[] = [];
  const stop = owned?.stop ?? null;
  if (owned !== null && stop !== null) {
    if (owned.stopHit !== null) reasons.push(`It reached your stop of ${usd(stop)} on ${owned.stopHit}`);
    else if (price !== null && price.close <= stop) reasons.push(`It closed at ${usd(price.close)}, at or below your stop of ${usd(stop)}`);
  }
  if (review !== null && review.seriousProblem !== null) reasons.push(`Serious news: ${review.seriousProblem}`);
  if (review !== null && review.cameTrue !== null) reasons.push(capital(cameTrueText(review.cameTrue)));
  if (price !== null && price.sma200 !== null && price.close < price.sma200) {
    reasons.push(`It closed below its 200-day average (${usd(price.close)} against ${usd(price.sma200)})`);
  }
  if (growthDropped(facts, config.exit)) reasons.push(capital(growthDropText(facts)));
  return reasons;
}

export function labelCompany(input: LabelInput, config: TrendsConfig, now: number): LabelResult {
  const conditions = buyConditions(input, config, now);
  const warnings: string[] = [];
  const { price, facts, owned, review, score } = input;

  if (owned !== null) {
    if (owned.stop === null) warnings.push("Its price history no longer matches what you paid, probably because of a stock split, so your stop is not being watched. Remove the position and record it again at the new price and share count");
    const exits = exitReasons(input, config);
    if (exits.length > 0) return { label: "sell", reasons: exits, conditions, warnings };
    if (price === null) return { label: "unknown", reasons: ["There is no price for the latest session; check it with your broker"], conditions, warnings };
    if (price.sma200 === null) warnings.push("It has no 200-day average yet, so only your stop, its sales and the news can say Sell");
    if (facts.salesGrowthQuarterPct === null) warnings.push("Its sales growth is unknown, so a sharp drop would not be noticed here");
    if (review?.againstIt) warnings.push(`${againstText(review.against)}; read why`);
    return { label: "hold", reasons: ["Price trend and sales growth are still healthy, and your stop has not been reached"], conditions, warnings };
  }

  if (price === null) return { label: "unknown", reasons: ["There is no price for the latest session"], conditions, warnings };
  const failed = conditions.filter((c) => !c.passed);
  if (failed.length === 0) {
    if (review === null) warnings.push("The news has not been checked: ask for a news check before you act");
    return { label: "buy", reasons: ["Every condition for a Buy is met"], conditions, warnings };
  }
  if (score < config.passBelow) return { label: "pass", reasons: [`The score of ${score.toFixed(0)} is too low to be worth waiting for`], conditions, warnings };
  // The score comes last: a theme or a price says more about what to wait for.
  const [first, ...others] = failed;
  const ordered = first === conditions[0] ? [...others, first] : failed;
  return { label: "wait", reasons: [...new Set(ordered.map((c) => capital((c as Condition).detail)))], conditions, warnings };
}

/** When to look at a company again: weekly, or the day after its earnings report if that comes first. */
export function nextReview(facts: CompanyFacts, config: TrendsConfig, from: number, now: number): { date: string; why: string } {
  const regular = from + config.reviewEveryDays * DAY;
  const report = facts.earningsDate;
  if (report !== null && report > now && report + DAY < regular) return { date: date(report + DAY), why: "the day after its earnings report" };
  return { date: date(regular), why: "regular check" };
}
