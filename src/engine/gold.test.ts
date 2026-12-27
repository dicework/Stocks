import { describe, it } from "node:test";

import { DEFAULT_CONFIG } from "../config.ts";
import { closeTo, equal } from "../core/testing.ts";
import type { SmallCompanyFacts } from "../data/types.ts";
import { brokenReasons, findGold } from "./gold.ts";
import { facts } from "./trend-testing.ts";

const G = DEFAULT_CONFIG.gold;

/** Worth $1B, earns $50M of free cash and $60M of operating profit on $600M of assets; 30 points ahead of the index. */
function small(symbol: string, over: Partial<SmallCompanyFacts> = {}): SmallCompanyFacts {
  return {
    ...facts({ symbol, price: 50, marketCap: 1e9, revenueTtm: 4e8 + symbol.length + symbol.charCodeAt(0), operatingMarginPct: 15, grossMarginPct: 50, freeCashFlowTtm: 5e7, netDebt: 0, shareCountGrowthPct: 1, salesGrowthQuarterPct: 20, salesGrowthTtmPct: 20 }),
    totalAssets: 6e8,
    avgDollarVolume: 2e7,
    sma200: 45,
    yearReturnPct: 40,
    ...over,
  };
}
const passing = (over: Partial<SmallCompanyFacts>): number => findGold([small("A", over)], 10, G).candidates.length;

describe("findGold", () => {
  it("scores each part by hand-checked arithmetic", () => {
    const [c] = findGold([small("A", { revenueTtm: 4e8 })], 10, G).candidates;
    // 5% cash yield is half of 10%; 60/600 = 10% is half of 20%; 30 points is 60% of 50.
    closeTo(c?.parts.cash, 40 * 0.5, 9);
    closeTo(c?.parts.profit, 30 * 0.5, 9);
    closeTo(c?.parts.strength, 15 * 0.6, 9);
    // ln(10B / 1B) / ln(10B / 300M)
    closeTo(c?.parts.size, 15 * (Math.log(10) / Math.log(10 / 0.3)), 9);
    closeTo(c?.score, 20 + 15 + 9 + 15 * (Math.log(10) / Math.log(10 / 0.3)), 9);
    closeTo(c?.excessYearPct, 30, 9);
  });

  it("never gives more than 100 or less than 0", () => {
    const best = findGold([small("A", { marketCap: 3e8, freeCashFlowTtm: 5.9e7, operatingMarginPct: 90, yearReturnPct: 400 })], 10, G).candidates[0];
    closeTo(best?.score, 100, 9);
    const poor = findGold([small("A", { marketCap: 1e10, freeCashFlowTtm: 1, operatingMarginPct: 0.0001, yearReturnPct: -50 })], 10, G).candidates[0];
    closeTo(poor?.score, 0, 3);
  });

  it("applies every rule at its limit", () => {
    equal(passing({}), 1);
    const fails: Array<Partial<SmallCompanyFacts>> = [
      { sector: "Finance" }, { sector: "Energy Minerals" }, { industry: "Marine Shipping" }, { price: 2.99 }, { avgDollarVolume: 2.9e6 },
      { salesGrowthQuarterPct: 9.9 }, { salesGrowthTtmPct: 9.9 }, { grossMarginPct: 29.9 }, { operatingMarginPct: 0 }, { freeCashFlowTtm: 0 },
      { freeCashFlowTtm: 2.01e8 }, { shareCountGrowthPct: 5.1 }, { netDebt: 2.01e8 }, { sma200: 50 }, { sma200: 33 },
    ];
    equal(fails.map(passing), fails.map(() => 0));
    equal([{ freeCashFlowTtm: 2e8 }, { shareCountGrowthPct: 5 }, { netDebt: 2e8 }, { sma200: 33.4 }].map(passing), [1, 1, 1, 1]);
  });

  it("fails a company with a missing figure instead of passing it silently", () => {
    const needed = ["sector", "industry", "price", "marketCap", "salesGrowthQuarterPct", "salesGrowthTtmPct", "grossMarginPct", "operatingMarginPct", "freeCashFlowTtm", "netDebt", "shareCountGrowthPct", "revenueTtm", "totalAssets", "avgDollarVolume", "sma200", "yearReturnPct"] as const;
    equal(needed.map((key) => [key, passing({ [key]: null })]), needed.map((key) => [key, 0]));
  });

  it("ranks the best first, counts what each rule leaves and keeps one share class", () => {
    const { candidates, funnel } = findGold([small("A"), small("B", { freeCashFlowTtm: 9e7 }), small("C", { grossMarginPct: 5 }), small("BB", { revenueTtm: small("B").revenueTtm, avgDollarVolume: 5e6 })], 10, G);
    equal(candidates.map((c) => c.facts.symbol), ["B", "A"]);
    equal([funnel[0]?.left, funnel.at(-1)?.left], [3, 2]);
  });
});

describe("brokenReasons", () => {
  const reasons = (over: Parameters<typeof facts>[0]): number => brokenReasons(facts(over), G.exit).length;

  it("needs four weak quarters, not one, and never looks at the price", () => {
    equal(reasons({ salesGrowthQuarterPct: -30, salesGrowthTtmPct: 5, price: 1 }), 0);
    equal(brokenReasons(facts({ salesGrowthTtmPct: -8 }), G.exit), ["Sales of the last four quarters fell 8%"]);
  });

  it("sells on losses only when cash burns too, and on many new shares", () => {
    equal([reasons({ operatingMarginPct: -5 }), reasons({ operatingMarginPct: -5, freeCashFlowTtm: -1 }), reasons({ shareCountGrowthPct: 15 }), reasons({ shareCountGrowthPct: 16 })], [0, 1, 0, 1]);
  });

  it("does not sell because a figure is unknown", () => {
    equal(reasons({ salesGrowthTtmPct: null, operatingMarginPct: null, freeCashFlowTtm: null, shareCountGrowthPct: null }), 0);
  });
});
