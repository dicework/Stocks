/**
 * Turns everything known about a candidate into one of three answers:
 *
 *   ready  - every rule passes; here is the entry, stop, target and size.
 *   watch  - a good stock, but not a good entry today; here is what to wait for.
 *   avoid  - fails a rule that matters; here is which one.
 *
 * The rules are deterministic and ordered, and every answer carries the reasons
 * that produced it. Jev's news flags only move a candidate when config says so. Claude and
 * Codex run on demand, after the scan, and are layered on top by `applyReviews`: they can
 * only take a stock off the buy list by pointing to a specific problem.
 */

import type { AppConfig, FunnelConfig } from "../config.ts";
import { AI_TITLES, aiOf } from "../data/ai.ts";
import type { BrokerSymbol } from "../data/mt5.ts";
import type { Fundamentals } from "../data/types.ts";
import { planStop, planTarget, type SizingConstraint, sizePosition, type StopPlan } from "../core/risk.ts";
import type { DeepAnalysis } from "./deep-analysis.ts";
import { daysToEarnings, type FilterResult } from "./filters.ts";
import { type ArticleEvent, EVENT_LABELS, EVENT_NAMES, type JevAssessment, type JevQuestionId, RED_FLAGS } from "./jev.ts";
import type { TechnicalResult } from "./technical.ts";

export type Status = "ready" | "watch" | "avoid";
export type MarketRegime = "healthy" | "defensive";

export interface TradePlan {
  /** Reference entry: the last completed close. */
  entry: number;
  /**
   * Do not chase above this; half an average daily range over the reference entry.
   * Shares are sized at this price, so the risk budget holds for any fill up to it.
   */
  maxEntry: number;
  stop: number;
  stopBasis: StopPlan["basis"];
  stopDistancePct: number;
  target1: number;
  target2: number;
  rewardToRisk1: number;
  rewardToRisk2: number;
  targetCappedByStructure: boolean;
  shares: number;
  positionValue: number;
  riskAmount: number;
  riskPct: number;
  sizingConstraint: SizingConstraint;
  sizingRejected: string | null;
  /** Margin the position would tie up at the broker, in dollars; 0 without a broker. */
  marginUsd: number;
}

export interface Decision {
  status: Status;
  /** One line a person can act on without opening anything else. */
  headline: string;
  /** Why this status, most important first, in plain language. */
  reasons: string[];
  /** Things worth knowing that did not change the status. */
  warnings: string[];
  plan: TradePlan | null;
  /** Ordering key for the dashboard: higher first. */
  rankScore: number;
  /**
   * Why an AI's review would be worth asking for, when the news check left something
   * open; null when it did not. Absent in scans saved before it existed: read it as null.
   */
  aiCheck?: string | null;
}

export interface PortfolioState {
  equity: number;
  /** Open risk across existing positions, in percent of equity. */
  currentHeatPct: number;
  openPositions: number;
  heldSymbols: ReadonlySet<string>;
  /** Market value of open positions, which uses up buying power. */
  openNotional: number;
  /** Live positions per industry and per sector, for the concentration limits. */
  industryCounts: ReadonlyMap<string, number>;
  sectorCounts: ReadonlyMap<string, number>;
  /** The broker's free margin in dollars; only known when sizing against MT5. */
  freeMarginUsd?: number;
}

/** Portfolio state after adding one more live position. */
export function withPosition(
  state: PortfolioState,
  position: { symbol: string; riskPct: number; notional: number; industry: string | null; sector: string | null; marginUsd?: number },
): PortfolioState {
  const bump = (counts: ReadonlyMap<string, number>, key: string | null): Map<string, number> => {
    const next = new Map(counts);
    if (key !== null) next.set(key, (next.get(key) ?? 0) + 1);
    return next;
  };
  return {
    equity: state.equity,
    currentHeatPct: state.currentHeatPct + position.riskPct,
    openPositions: state.openPositions + 1,
    heldSymbols: new Set([...state.heldSymbols, position.symbol]),
    openNotional: state.openNotional + position.notional,
    industryCounts: bump(state.industryCounts, position.industry),
    sectorCounts: bump(state.sectorCounts, position.sector),
    ...(state.freeMarginUsd === undefined ? {} : { freeMarginUsd: state.freeMarginUsd - (position.marginUsd ?? 0) }),
  };
}

export interface DecisionInput {
  fundamentals: Fundamentals;
  technical: TechnicalResult;
  filters: FilterResult;
  jev: JevAssessment | null;
  /** How the connected broker lists the stock, when sizing against MT5. */
  broker?: BrokerSymbol | null;
  regime: MarketRegime;
  portfolio: PortfolioState;
  now: number;
}

/** A typical swing hold; earnings inside this window are flagged, not rejected. */
const HOLDING_WINDOW_DAYS = 30;

/** Float slack for threshold comparisons on derived ratios. */
const RATIO_EPSILON = 1e-9;

const usd = (x: number): string => `$${x.toFixed(2)}`;

export function buildPlan(
  technical: TechnicalResult,
  config: AppConfig,
  regime: MarketRegime,
  portfolio: PortfolioState,
  broker: BrokerSymbol | null = null,
): TradePlan {
  const s = technical.snapshot;
  const risk = config.risk;
  const entry = s.close;

  const stopPlan = planStop({
    entry,
    atr: s.atr,
    side: "long",
    structureLevel: s.support,
    atrMultiple: risk.stopAtrMultiple,
    structureBufferAtr: risk.structureBufferAtr,
    minStopPct: risk.minStopPct,
    maxStopPct: risk.maxStopPct,
    // A correction is bought on the idea that its low holds, so the stop goes under that low.
    structurePreference: technical.setup.type === "dip" || technical.setup.type === "correcting" ? "always" : "tighter",
  });

  // A breakout is a bet that the overhead level gives way, so that level cannot
  // also be the reason the target is capped. Other setups respect it.
  const levelAhead = technical.setup.type === "breakout" ? null : s.resistance;
  const [r1, r2] = risk.targetR;
  const t1 = planTarget(entry, stopPlan.stop, "long", r1, levelAhead);
  const t2 = planTarget(entry, stopPlan.stop, "long", r2, levelAhead);

  const riskPerTradePct =
    regime === "defensive" ? risk.riskPerTradePct * config.regime.defensiveRiskMultiplier : risk.riskPerTradePct;

  // Size for the worst acceptable fill. Sizing at the close would let a fill at
  // maxEntry carry up to a quarter more risk than the budget allows.
  const maxEntry = entry + 0.5 * s.atr;

  // With a broker connected, a position never uses more leverage than the broker
  // allows on this share, nor more margin than the account has free. A share whose
  // requirement MT5 cannot state counts as needing full margin.
  const marginPct = broker === null ? null : (broker.marginPct ?? 100);
  const leverage = marginPct === null ? risk.leverage : Math.max(1, Math.min(risk.leverage, 100 / marginPct));
  const ownBuyingPower = Math.max(0, portfolio.equity * risk.leverage - portfolio.openNotional);
  const brokerBuyingPower =
    marginPct === null || portfolio.freeMarginUsd === undefined
      ? Number.POSITIVE_INFINITY
      : Math.max(0, portfolio.freeMarginUsd) / (marginPct / 100);
  const sizing = sizePosition({
    equity: portfolio.equity,
    riskPerTradePct,
    entry: maxEntry,
    stop: stopPlan.stop,
    side: "long",
    maxPositionPct: risk.maxPositionPct,
    leverage,
    buyingPowerLeft: Math.min(ownBuyingPower, brokerBuyingPower),
    maxPortfolioHeatPct: risk.maxPortfolioHeatPct,
    currentHeatPct: portfolio.currentHeatPct,
    advDollar: s.avgDollarVolume,
    maxAdvParticipationPct: risk.maxAdvParticipationPct,
  });

  return {
    entry,
    maxEntry,
    stop: stopPlan.stop,
    stopBasis: stopPlan.basis,
    stopDistancePct: stopPlan.distancePct,
    target1: t1.target,
    target2: t2.target,
    rewardToRisk1: t1.rr,
    rewardToRisk2: t2.rr,
    targetCappedByStructure: t1.cappedByStructure,
    shares: sizing.shares,
    positionValue: sizing.notional,
    riskAmount: sizing.riskAmount,
    riskPct: sizing.riskPct,
    sizingConstraint: sizing.constraint,
    sizingRejected: sizing.rejectedReason ?? null,
    marginUsd: marginPct === null ? 0 : sizing.notional * (marginPct / 100),
  };
}

export function decide(input: DecisionInput, config: AppConfig): Decision {
  const { fundamentals, technical, filters, jev, regime, portfolio } = input;
  const s = technical.snapshot;
  const symbol = fundamentals.symbol;
  const warnings = collectWarnings(input, config);

  const rankScore = technical.score;

  const avoid = (reasons: string[]): Decision => ({
    status: "avoid",
    headline: `Skip ${symbol}: ${reasons[0] ?? "does not qualify"}`,
    reasons,
    warnings,
    plan: null,
    rankScore,
    aiCheck: null,
  });

  // --- Avoid: a rule that matters failed.
  if (!filters.passed) {
    return avoid(filters.failures.map((f) => `Fails: ${f.toLowerCase()}`));
  }
  if (technical.setup.type === "none") {
    return avoid([technical.setup.description]);
  }
  if (technical.score < config.funnel.minTechnicalScore) {
    return avoid([
      `Technical score ${technical.score.toFixed(0)} is below the ${config.funnel.minTechnicalScore} minimum`,
    ]);
  }
  const plan = buildPlan(technical, config, regime, portfolio, input.broker ?? null);

  const watch = (reasons: string[], aiCheck: string | null = null): Decision => ({
    status: "watch",
    headline: `Wait on ${symbol}: ${reasons[0] ?? "entry not right yet"}`,
    reasons,
    warnings,
    plan,
    rankScore,
    aiCheck,
  });

  // --- Watch: good stock, wrong moment or no room in the portfolio.
  if (portfolio.heldSymbols.has(symbol)) {
    return watch(["You already own it"]);
  }
  const industry = fundamentals.industry;
  if (industry !== null && (portfolio.industryCounts.get(industry) ?? 0) >= config.risk.maxPositionsPerIndustry) {
    return watch([`Already holding ${config.risk.maxPositionsPerIndustry} in ${industry}; another would be the same bet`]);
  }
  const sector = fundamentals.sector;
  if (sector !== null && (portfolio.sectorCounts.get(sector) ?? 0) >= config.risk.maxPositionsPerSector) {
    return watch([`Already holding ${config.risk.maxPositionsPerSector} in ${sector}`]);
  }
  if (s.overextensionAtr > config.technical.overextendedAtr) {
    return watch([
      `Stretched: ${s.overextensionAtr.toFixed(1)} daily ranges above its ${s.smaPeriods.fast}-day average. ` +
        `A pullback toward ${usd(s.smaFast)} would be a better entry`,
    ]);
  }
  if (technical.setup.type === "continuation") {
    return watch([`No entry trigger yet. Watch for a pullback toward ${usd(s.smaFast)} or a push through the recent high`]);
  }
  if (technical.setup.type === "correcting") return watch([technical.setup.description]);
  if (plan.rewardToRisk1 + RATIO_EPSILON < config.risk.minRewardToRisk) {
    return watch([
      `Reward is only ${plan.rewardToRisk1.toFixed(1)}x the risk (needs ${config.risk.minRewardToRisk}x)` +
        (plan.targetCappedByStructure && s.resistance !== null ? `; resistance at ${usd(s.resistance)} is in the way` : ""),
    ]);
  }
  if (portfolio.openPositions >= config.risk.maxOpenPositions) {
    return watch([`Already at the ${config.risk.maxOpenPositions}-position limit`]);
  }
  if (plan.sizingRejected !== null) {
    return watch([`Cannot size a position: ${plan.sizingRejected}`]);
  }
  if (config.funnel.jevAffectsRanking) {
    // Fail closed: once the news check decides, a stock it could not check is not a buy.
    if (jev === null) return watch(["Jev has not checked its news; read it before buying"]);
    if (jev.flagged) {
      const events = jev.detected.filter((id) => RED_FLAGS.includes(id)).map((id) => EVENT_LABELS[id]);
      return watch([`Recent news reports ${events.join(" and ")}; read it before buying`], restsOnTitlesAlone(jev) ? TITLES_ALONE_CHECK : null);
    }
  }

  // --- Ready.
  const setupWord = technical.setup.type === "breakout" ? "Breakout" : technical.setup.type === "dip" ? "Correction" : "Pullback";
  return {
    status: "ready",
    headline:
      `Buy ${plan.shares} ${symbol} near ${usd(plan.entry)} (not above ${usd(plan.maxEntry)}), ` +
      `stop ${usd(plan.stop)}, target ${usd(plan.target1)}`,
    reasons: [
      `${setupWord}: ${technical.setup.description}`,
      `Technical score ${technical.score.toFixed(0)}/100`,
      `Bought near ${usd(plan.entry)}: risk ${usd(plan.shares * (plan.entry - plan.stop))} to make ` +
        `${usd(plan.shares * (plan.target1 - plan.entry))} (${plan.rewardToRisk1.toFixed(1)}x). ` +
        `Filled at the ${usd(plan.maxEntry)} limit, risk is at most ${usd(plan.riskAmount)} (${plan.riskPct.toFixed(2)}% of the account)`,
    ],
    warnings,
    plan,
    rankScore,
    aiCheck: unsureAboutNews(jev, config.funnel),
  };
}

const TITLES_ALONE_CHECK =
  "Kept off Buy by a warning read from a headline alone; no full article confirmed it. An AI check can tell whether it is real.";

/** True when no article's full text backs any of the red flags Jev found: they rest on headline titles. */
function restsOnTitlesAlone(jev: JevAssessment): boolean {
  return jev.detected.filter((id) => RED_FLAGS.includes(id)).every((id) => (jev.evidence[id as ArticleEvent]?.length ?? 0) === 0);
}

/**
 * A stock Jev read whose most likely red flag fell short of the flag threshold but not
 * by much: it neither found the warning sign nor ruled it out, which Claude can settle.
 */
function unsureAboutNews(jev: JevAssessment | null, funnel: FunnelConfig): string | null {
  if (jev === null || jev.headlineCount === 0) return null;
  let top: { id: JevQuestionId; probability: number } | null = null;
  for (const id of RED_FLAGS) {
    const probability = jev.probabilities[id];
    if (probability !== undefined && (top === null || probability > top.probability)) top = { id, probability };
  }
  if (top === null || top.probability < funnel.jevUnsureFrom || top.probability >= funnel.jevFlagProbability) return null;
  return `Jev is unsure whether the news reports ${EVENT_NAMES[top.id]} (${(top.probability * 100).toFixed(0)}% sure); an AI check can settle it`;
}

function collectWarnings(input: DecisionInput, config: AppConfig): string[] {
  const { fundamentals, jev, regime, now } = input;
  const warnings: string[] = [];

  const days = daysToEarnings(fundamentals, now);
  if (fundamentals.earningsDate === null) {
    warnings.push("Next earnings date unknown; check before buying");
  } else if (days !== null && days <= HOLDING_WINDOW_DAYS) {
    warnings.push(`Earnings in ${days} days, inside a typical holding period`);
  }

  if (regime === "defensive") {
    warnings.push(
      `The broad market is below its ${config.regime.smaPeriod}-day average; position size is cut to ` +
        `${(config.regime.defensiveRiskMultiplier * 100).toFixed(0)}%`,
    );
  }

  if (jev !== null) {
    const shadow = config.funnel.jevAffectsRanking ? "" : " (shadow mode: shown, not used to decide)";
    const concerns: JevQuestionId[] = [...RED_FLAGS, "downgrade", "companySetback"];
    for (const id of jev.detected.filter((d) => concerns.includes(d))) {
      const p = ((jev.probabilities[id] ?? 0) * 100).toFixed(0);
      warnings.push(`News check: recent news appears to report ${EVENT_LABELS[id]} (Jev ${p}% sure)${shadow}`);
    }
  }

  return warnings;
}

/** A review that counts, and whether it was made for an earlier scan. */
export interface CountedReview {
  review: DeepAnalysis;
  earlier: boolean;
}

/** "Claude's review argues against it", "Claude's and Codex's reviews argue against it", "an earlier Claude review argues against it". */
function whoArguesAgainst(reviews: readonly CountedReview[]): string {
  const [first] = reviews;
  if (reviews.length === 1 && first?.earlier) return `an earlier ${AI_TITLES[aiOf(first.review)]} review argues against it`;
  const names = reviews.map((r) => `${AI_TITLES[aiOf(r.review)]}'s`).join(" and ");
  return reviews.length === 1 ? `${names} review argues against it` : `${names} reviews argue against it`;
}

/**
 * Layers the reviews onto the decision the scan made: at most one from each AI.
 *
 * Always applied to the scan's own decision, never to a previous result, so running a
 * review again replaces its effect instead of stacking it. When either AI argues against
 * the trade it leaves the buy list, whatever the other one says; anything else only adds
 * context. Position sizes are never touched: a stock that becomes available again is
 * sized by the next scan, with the rest of the portfolio in view.
 * An `earlier` review was carried over from an earlier scan, so its words say so.
 */
export function applyReviews(scanDecision: Decision, reviews: readonly CountedReview[], symbol: string): Decision {
  const warnings = [...scanDecision.warnings];
  for (const { review } of reviews) {
    const whose = `${AI_TITLES[aiOf(review)]}'s`;
    for (const event of review.upcomingEvents.slice(0, 2)) warnings.push(`Upcoming: ${event.text}`);
    if (review.unverifiedCount > 0) {
      warnings.push(
        `${review.unverifiedCount} of ${whose} points cite a page its searches never returned; ` +
          "they may be misremembered, so check them before relying on them",
      );
    }
    const unconfirmed = review.unconfirmedCount ?? 0;
    if (unconfirmed > 0) {
      warnings.push(
        `${unconfirmed} of ${whose} points are not stated on the page they cite (checked by Jev and by matching figures); ` +
          "check them before relying on them",
      );
    }
  }
  if (reviews.some((r) => r.review.valuation === "extreme")) warnings.push("Valuation is extreme; disappointments hit hard");

  const against = reviews.filter((r) => r.review.verdict === "argues_against");
  const reasons = against.length > 0 ? scanDecision.reasons.map((r) => `Before the review: ${r}`) : [...scanDecision.reasons];
  const objections: string[] = [];
  for (const { review, earlier } of reviews) {
    const name = AI_TITLES[aiOf(review)];
    const which = earlier ? `An earlier ${name} review` : `${name}'s news and business review`;
    // Support only counts as a reason when it rests on news the review actually found,
    // on a page that was not found to say something else.
    const newsBacked = [...review.catalysts, ...review.risks, ...review.upcomingEvents].some(
      (p) => (p.check === "search" || p.check === "headline") && p.page?.status !== "not-confirmed",
    );
    if (review.verdict === "argues_against") {
      objections.push(`${which} argues against it: ${review.summary}`);
    } else if (review.verdict === "supports_trade" && newsBacked) {
      reasons.push(`${which} supports it: ${review.summary}`);
    } else if (review.verdict === "supports_trade") {
      warnings.push(`${earlier ? `An earlier ${name} review leaned` : `${name} leans`} towards it but found no news source to back that: ${review.summary}`);
    } else {
      warnings.push(`${earlier ? `An earlier ${name} review was` : `${name}'s review is`} neutral: ${review.summary}`);
    }
  }

  if (against.length === 0) return { ...scanDecision, reasons, warnings };
  return {
    status: "avoid",
    headline: `Skip ${symbol}: ${whoArguesAgainst(against)}`,
    reasons: [...objections, ...reasons],
    warnings,
    plan: null,
    rankScore: scanDecision.rankScore,
  };
}
