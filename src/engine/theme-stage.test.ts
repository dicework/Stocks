import { describe, it } from "node:test";

import { DEFAULT_CONFIG } from "../config.ts";
import { equal } from "../core/testing.ts";
import type { CompanyFacts } from "../data/types.ts";
import type { PriceFacts } from "./company-score.ts";
import { type Member, themeStage } from "./theme-stage.ts";
import { THEMES, themeOf } from "./themes.ts";
import { facts, price } from "./trend-testing.ts";

const T = DEFAULT_CONFIG.trends;
/** Five companies, each with its own distance from the 200-day average. */
const theme = (above: Array<number | null>, p: Partial<PriceFacts> = {}, f: Partial<CompanyFacts> = {}): Member[] =>
  above.map((aboveSma200Pct) => ({ facts: facts(f), price: price({ aboveSma200Pct, ...p }) }));

describe("themeStage", () => {
  it("is Growing when sales grow, most stocks trend up and they beat the market", () => {
    const s = themeStage(theme([5, 8, 10, -3, -6]), T);
    equal([s.stage, s.breadthPct, s.aboveSma200Pct, s.growthPct, s.growthChangePts], ["growing", 60, 5, 60, 20]);
  });

  it("is Crowded when nearly all are far above their average, whatever the sales", () => {
    equal(themeStage(theme([25, 30, 60, 40, -5]), T).stage, "crowded");
    equal(themeStage(theme([24, 24, 60, 40, -5]), T).stage, "growing");
  });

  it("is Early when growth speeds up and the last three months turned, before most trend up", () => {
    equal(themeStage(theme([5, 8, -10, -3, -6], { excessLongPct: -10, excessShortPct: 4 }), T).stage, "early");
    equal(themeStage(theme([5, 8, -10, -3, -6], { excessLongPct: -10, excessShortPct: 4 }, { salesGrowthPriorQuarterPct: 70 }), T).stage, "fading");
  });

  it("is Fading when sales or prices do not confirm the story", () => {
    equal(themeStage(theme([5, 8, 10, 3, -6], {}, { salesGrowthQuarterPct: 14 }), T).stage, "fading");
    equal(themeStage(theme([5, 8, 10, 3, -6], { excessLongPct: -1, excessShortPct: -1 }), T).stage, "fading");
  });

  it("does not guess from too few companies, and ignores the growth of tiny ones", () => {
    equal(themeStage(theme([5, 8, 10, 3]), T).stage, "unknown");
    equal(themeStage(theme([5, 8, 10, 3, null]), T).stage, "unknown");
    equal(themeStage(theme([5, 8, 10, 3, 4], {}, { revenueTtm: 1_000_000 }), T).stage, "unknown");
    equal(themeStage([], T).stage, "unknown");
    const mixed = [...theme([5, 8, 10, 3, 4], {}, { salesGrowthQuarterPct: 20 }), ...theme([5, 5, 5], {}, { revenueTtm: 1_000_000, salesGrowthQuarterPct: 900 })];
    equal(themeStage(mixed, T).growthPct, 20);
  });
});

describe("THEMES", () => {
  it("lists every company once, with its exchange, and enough of them per theme", () => {
    const all = THEMES.flatMap((t) => t.symbols);
    equal(new Set(all).size, all.length);
    equal(all.filter((s) => !/^(NASDAQ|NYSE|AMEX):[A-Z.]{1,6}$/.test(s)), []);
    equal(THEMES.filter((t) => t.symbols.length < T.stage.minMembers * 2).map((t) => t.id), []);
    // Two exchanges can share a ticker, and labels are kept by ticker.
    equal(new Set(all.map((s) => s.split(":")[1])).size, all.length);
    equal([themeOf("NASDAQ:SNDK")?.id, themeOf("NYSE:XYZ")], ["memory", null]);
  });
});
