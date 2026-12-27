/**
 * Which stage a theme is in, from its companies' sales and prices.
 *
 *   Early    sales are growing and speeding up, and its stocks have started to beat
 *            the market, but most are not in an uptrend yet.
 *   Growing  sales are growing, most stocks are in an uptrend and beat the market.
 *   Crowded  nearly all are in an uptrend and far above their average price: the story
 *            is known and paid for, and disappointments fall hardest here.
 *   Fading   sales or prices do not confirm the story now.
 *
 * Typical values are medians, so one huge or tiny company cannot carry a theme.
 */

import type { TrendsConfig } from "../config.ts";
import { quantile } from "../core/math.ts";
import type { CompanyFacts } from "../data/types.ts";
import { hasRealSales, type PriceFacts } from "./company-score.ts";

export type Stage = "early" | "growing" | "crowded" | "fading" | "unknown";

export const STAGE_NAMES: Record<Stage, string> = { early: "Early", growing: "Growing", crowded: "Crowded", fading: "Fading", unknown: "No data" };

export interface ThemeStage {
  stage: Stage;
  /** Why, in one plain sentence. */
  reason: string;
  /** Companies with a current price, out of all in the theme. */
  priced: number;
  members: number;
  /** Medians over the companies with enough sales. */
  growthPct: number | null;
  growthChangePts: number | null;
  /** Share of stocks above their 200-day average. */
  breadthPct: number | null;
  /** Median distance from the 200-day average. */
  aboveSma200Pct: number | null;
  /** Median strength against the market over about six and three months. */
  excessLongPct: number | null;
  excessShortPct: number | null;
}

export interface Member {
  facts: CompanyFacts;
  price: PriceFacts | null;
}

const known = (xs: ReadonlyArray<number | null>): number[] => xs.filter((x): x is number => x !== null);
const median = (xs: ReadonlyArray<number | null>): number | null => {
  const values = known(xs);
  return values.length === 0 ? null : quantile(values, 0.5);
};

export function themeStage(members: readonly Member[], config: TrendsConfig): ThemeStage {
  const prices = members.flatMap((m) => (m.price === null ? [] : [m.price]));
  const selling = members.map((m) => m.facts).filter((f) => hasRealSales(f, config) === true);
  const long = known(prices.map((p) => p.aboveSma200Pct));
  const measures = {
    priced: prices.length,
    members: members.length,
    growthPct: median(selling.map((f) => f.salesGrowthQuarterPct)),
    growthChangePts: median(
      selling.map((f) => (f.salesGrowthQuarterPct === null || f.salesGrowthPriorQuarterPct === null ? null : f.salesGrowthQuarterPct - f.salesGrowthPriorQuarterPct)),
    ),
    breadthPct: long.length === 0 ? null : (long.filter((x) => x > 0).length / long.length) * 100,
    aboveSma200Pct: median(long),
    excessLongPct: median(prices.map((p) => p.excessLongPct)),
    excessShortPct: median(prices.map((p) => p.excessShortPct)),
  };
  const { stage, reason } = decide(measures, long.length, selling.length, config.stage);
  return { ...measures, stage, reason: reason.charAt(0).toUpperCase() + reason.slice(1) };
}

type Measures = Omit<ThemeStage, "stage" | "reason">;

function decide(m: Measures, trending: number, selling: number, rules: TrendsConfig["stage"]): Pick<ThemeStage, "stage" | "reason"> {
  const { growthPct, breadthPct, aboveSma200Pct, excessLongPct, excessShortPct } = m;
  if (
    trending < rules.minMembers || selling === 0 ||
    growthPct === null || breadthPct === null || aboveSma200Pct === null || excessLongPct === null || excessShortPct === null
  ) {
    return { stage: "unknown", reason: "Too few companies with figures to judge it" };
  }
  const uptrend = `${breadthPct.toFixed(0)}% of its stocks are in an uptrend`;
  const sales = `typical sales growth is ${growthPct.toFixed(0)}%`;
  const against = (x: number, months: number): string => `the typical stock is ${Math.abs(x).toFixed(0)} points ${x >= 0 ? "ahead of" : "behind"} the market over ${months} months`;

  if (breadthPct >= rules.crowdedBreadthPct && aboveSma200Pct >= rules.crowdedAbovePct) {
    return { stage: "crowded", reason: `${uptrend} and the typical one is ${aboveSma200Pct.toFixed(0)}% above its average price: much is already paid for` };
  }
  const growing = growthPct >= rules.minGrowthPct;
  if (growing && breadthPct >= rules.growingBreadthPct && excessLongPct > 0) {
    return { stage: "growing", reason: `${sales}, ${uptrend}, and ${against(excessLongPct, 6)}` };
  }
  if (growing && (m.growthChangePts ?? 0) > 0 && excessShortPct > 0) {
    return { stage: "early", reason: `${sales} and speeding up, and ${against(excessShortPct, 3)}, but only ${uptrend}` };
  }
  if (!growing) return { stage: "fading", reason: `${sales}, below the ${rules.minGrowthPct}% a growing theme needs; ${uptrend}` };
  return { stage: "fading", reason: `${sales}, but prices do not confirm it: only ${uptrend}, and ${against(excessLongPct, 6)}` };
}
