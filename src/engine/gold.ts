/**
 * The Gold mines rules: which smaller companies are worth a small bet on becoming
 * many times bigger, in which order, and when the reason for the bet is gone.
 *
 * What they lean on: Yartseva's study of 464 US stocks that rose tenfold (free cash
 * flow against the price, profitability and small size mattered; past growth did not
 * predict), and Bessembinder's work (a few companies make nearly all the gains, and
 * what can be known beforehand explains very little). Yartseva's "buy near the year's
 * low" is left out on purpose: she only looked at stocks known to have risen tenfold,
 * where any low price is a good one by definition.
 */

import type { GoldConfig, GoldWeights } from "../config.ts";
import { normalize } from "../core/math.ts";
import type { CompanyFacts, SmallCompanyFacts } from "../data/types.ts";

/** A company that passed every rule, with the figures the score came from. */
export interface GoldCandidate {
  facts: SmallCompanyFacts;
  score: number;
  /** Points per part, out of 100 together. */
  parts: Record<keyof GoldWeights, number>;
  cashYieldPct: number;
  profitOnAssetsPct: number;
  /** Price change over a year minus the index's, in percentage points. */
  excessYearPct: number;
}

/** How many companies were left after each rule. */
export interface FunnelStep {
  rule: string;
  left: number;
}

const ratioPct = (part: number | null, whole: number | null): number | null => (part === null || whole === null || !(whole > 0) ? null : (part / whole) * 100);
const cashYield = (f: CompanyFacts): number | null => ratioPct(f.freeCashFlowTtm, f.marketCap);
const profitOnAssets = (f: SmallCompanyFacts): number | null =>
  f.revenueTtm === null || f.operatingMarginPct === null ? null : ratioPct(f.revenueTtm * (f.operatingMarginPct / 100), f.totalAssets);

const atLeast = (x: number | null, min: number): boolean => x !== null && x >= min;
const atMost = (x: number | null, max: number): boolean => x !== null && x <= max;
const above = (x: number | null, bound: number): boolean => x !== null && x > bound;
const millions = (x: number): string => `$${(x / 1e6).toFixed(0)}M`;

/** The rules in order. A missing figure fails its rule. */
function rules(g: GoldConfig): Array<{ rule: string; passes: (f: SmallCompanyFacts) => boolean }> {
  return [
    {
      rule: "An ordinary business whose sales do not follow a world price or a regulator",
      passes: (f) => f.sector !== null && f.industry !== null && !g.excludedSectors.includes(f.sector) && !g.excludedIndustries.includes(f.industry) && !f.symbol.includes("/"),
    },
    { rule: `Easy to buy and sell: a price of $${g.minPrice} or more, ${millions(g.minDollarVolume)} traded a day`, passes: (f) => atLeast(f.price, g.minPrice) && atLeast(f.avgDollarVolume, g.minDollarVolume) },
    { rule: `Sales up ${g.minGrowthPct}% or more, last quarter and last year`, passes: (f) => atLeast(f.salesGrowthQuarterPct, g.minGrowthPct) && atLeast(f.salesGrowthTtmPct, g.minGrowthPct) },
    {
      rule: `Makes money: gross margin of ${g.minGrossMarginPct}% or more, an operating profit and cash left over`,
      passes: (f) => atLeast(f.grossMarginPct, g.minGrossMarginPct) && above(f.operatingMarginPct, 0) && above(f.freeCashFlowTtm, 0),
    },
    { rule: `Cash figures that can be true: at most ${g.maxCashYieldPct}% of its value in a year`, passes: (f) => atMost(cashYield(f), g.maxCashYieldPct) && profitOnAssets(f) !== null },
    { rule: `Few new shares: at most ${g.maxShareGrowthPct}% in the last year`, passes: (f) => atMost(f.shareCountGrowthPct, g.maxShareGrowthPct) },
    { rule: `Little debt: at most ${g.maxDebtYears} years of its cash flow`, passes: (f) => f.netDebt !== null && f.freeCashFlowTtm !== null && f.netDebt <= g.maxDebtYears * f.freeCashFlowTtm },
    {
      rule: `In an uptrend but not run up: 0 to ${g.maxAboveSma200Pct}% above its 200-day average`,
      passes: (f) => f.price !== null && above(f.sma200, 0) && f.price > (f.sma200 as number) && f.price <= (f.sma200 as number) * (1 + g.maxAboveSma200Pct / 100) && f.yearReturnPct !== null,
    },
  ];
}

/** Two share classes of one company report the same sales and assets: only the more traded one is kept. */
function oneClassEach(companies: readonly SmallCompanyFacts[]): SmallCompanyFacts[] {
  const best = new Map<string, SmallCompanyFacts>();
  for (const f of companies) {
    const key = f.revenueTtm === null || f.totalAssets === null ? f.providerSymbol : `${f.revenueTtm} ${f.totalAssets}`;
    const other = best.get(key);
    if (other === undefined || (f.avgDollarVolume ?? 0) > (other.avgDollarVolume ?? 0)) best.set(key, f);
  }
  return [...best.values()];
}

function scoreCompany(f: SmallCompanyFacts, indexYearPct: number, g: GoldConfig): GoldCandidate {
  // Every figure was checked by a rule before.
  const cashYieldPct = cashYield(f) as number;
  const profitOnAssetsPct = profitOnAssets(f) as number;
  const excessYearPct = (f.yearReturnPct as number) - indexYearPct;
  const { weights, fullMarks } = g;
  const parts = {
    cash: 100 * weights.cash * normalize(cashYieldPct, 0, fullMarks.cashYieldPct),
    profit: 100 * weights.profit * normalize(profitOnAssetsPct, 0, fullMarks.profitOnAssetsPct),
    // On a log scale: from $300M to $3B is as far as from $1B to $10B.
    size: 100 * weights.size * normalize(Math.log(g.maxMarketCap / (f.marketCap as number)), 0, Math.log(g.maxMarketCap / g.minMarketCap)),
    strength: 100 * weights.strength * normalize(excessYearPct, 0, fullMarks.excessPct),
  };
  return { facts: f, score: parts.cash + parts.profit + parts.size + parts.strength, parts, cashYieldPct, profitOnAssetsPct, excessYearPct };
}

/** Applies every rule, then ranks what is left, best first. */
export function findGold(companies: readonly SmallCompanyFacts[], indexYearPct: number, g: GoldConfig): { candidates: GoldCandidate[]; funnel: FunnelStep[] } {
  let left = oneClassEach(companies);
  const funnel: FunnelStep[] = [{ rule: `US-listed, worth ${millions(g.minMarketCap)} to $${(g.maxMarketCap / 1e9).toFixed(0)}B, sales of ${millions(g.minRevenueTtm)} or more`, left: left.length }];
  for (const { rule, passes } of rules(g)) {
    left = left.filter(passes);
    funnel.push({ rule, left: left.length });
  }
  const candidates = left.map((f) => scoreCompany(f, indexYearPct, g)).sort((a, b) => b.score - a.score || a.facts.symbol.localeCompare(b.facts.symbol));
  return { candidates, funnel };
}

/**
 * Why the business is no longer what was bought; empty while it is. The price alone is
 * never a reason. Four quarters are looked at, so one bad quarter does not sell a winner,
 * and an unknown figure is not a reason either.
 */
export function brokenReasons(f: CompanyFacts, exit: GoldConfig["exit"]): string[] {
  const reasons: string[] = [];
  if (f.salesGrowthTtmPct !== null && f.salesGrowthTtmPct < exit.minGrowthPct) {
    reasons.push(`Sales of the last four quarters ${f.salesGrowthTtmPct < 0 ? `fell ${Math.abs(f.salesGrowthTtmPct).toFixed(0)}%` : `grew only ${f.salesGrowthTtmPct.toFixed(0)}%`}`);
  }
  if (f.operatingMarginPct !== null && f.freeCashFlowTtm !== null && f.operatingMarginPct < 0 && f.freeCashFlowTtm < 0) {
    reasons.push("It now loses money and burns cash");
  }
  if (f.shareCountGrowthPct !== null && f.shareCountGrowthPct > exit.maxShareGrowthPct) {
    reasons.push(`It issued ${f.shareCountGrowthPct.toFixed(0)}% new shares in a year`);
  }
  return reasons;
}
