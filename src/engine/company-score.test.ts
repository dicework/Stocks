import { describe, it } from "node:test";

import { DEFAULT_CONFIG } from "../config.ts";
import { closeTo, equal, isNull } from "../core/testing.ts";
import { type CompanyScore, LONG_WINDOW, type PartId, priceFacts, priceForGrowth, scoreCompany, type ScoreInput } from "./company-score.ts";
import { daily, facts, price, SESSION_ZERO } from "./trend-testing.ts";

const T = DEFAULT_CONFIG.trends;
const DAY = 86_400_000;
const score = (over: Partial<ScoreInput> = {}): CompanyScore =>
  scoreCompany({ facts: facts(), price: price(), themeExcess: { longPct: 10, shortPct: 0 }, review: null, ...over }, T);
const part = (s: CompanyScore, id: PartId): [number, number] => {
  const p = s.parts.find((x) => x.id === id);
  return [Number(p?.points.toFixed(4)), Number(p?.unchecked.toFixed(4))];
};

describe("scoreCompany", () => {
  it("gives every point that figures can give, and leaves 15 for a Claude review", () => {
    const s = score();
    // Growth, finances, value (EV is 4.2x gross profit at 50% growth = 0.83), strength, shares.
    equal(s.parts.map((p) => [p.id, Number(p.points.toFixed(9))]), [["growth", 25], ["finances", 20], ["value", 20], ["strength", 15], ["insiders", 0], ["risk", 5]]);
    closeTo(s.total, 85, 9);
    closeTo(s.unchecked, 15, 9);
  });

  it("adds what a review found: insiders buying and clean news make 100, a warning takes both away", () => {
    closeTo(score({ review: { insiders: "net_buying", againstIt: false } }).total, 100, 9);
    closeTo(score({ review: { insiders: "mixed_or_routine", againstIt: false } }).total, 95, 9);
    const bad = score({ review: { insiders: "heavy_selling", againstIt: true } });
    closeTo(bad.total, 85, 9);
    closeTo(bad.unchecked, 0, 9);
    equal(part(score({ review: { insiders: "not_found", againstIt: false } }), "insiders"), [0, 10]);
  });

  it("scales sales growth from 0 to 60% and its change over ten points either way", () => {
    // 30% growth is half of 15 points; unchanged growth is half of 10.
    equal(part(score({ facts: facts({ salesGrowthQuarterPct: 30, salesGrowthPriorQuarterPct: 30 }) }), "growth"), [12.5, 0]);
    // 5 points slower: a quarter of 10.
    equal(part(score({ facts: facts({ salesGrowthQuarterPct: 30, salesGrowthPriorQuarterPct: 35 }) }), "growth"), [10, 0]);
    // At 400% growth a change of 20 points is small: the band is 100 points wide, so 0.4 of 10.
    equal(part(score({ facts: facts({ salesGrowthQuarterPct: 380, salesGrowthPriorQuarterPct: 400 }) }), "growth"), [19, 0]);
    equal(part(score({ facts: facts({ salesGrowthPriorQuarterPct: null }) }), "growth"), [15, 10]);
  });

  it("does not reward the growth or price of a company with hardly any sales", () => {
    const s = score({ facts: facts({ revenueTtm: 3_000_000, salesGrowthQuarterPct: 900 }) });
    equal(part(s, "growth"), [0, 0]);
    equal(part(s, "value"), [0, 0]);
    equal(part(score({ facts: facts({ revenueTtm: null }) }), "growth"), [0, 25]);
  });

  it("judges cash by debt when it makes cash and by runway when it burns it", () => {
    // Net debt of 5.5 years of cash flow is halfway between 8 and 3: 4 of 8 points, plus 12 for margins.
    equal(part(score({ facts: facts({ netDebt: 275_000_000 }) }), "finances"), [16, 0]);
    // 2.5 years of cash left is halfway between 1 and 4.
    equal(part(score({ facts: facts({ freeCashFlowTtm: -80_000_000 }) }), "finances"), [16, 0]);
    equal(part(score({ facts: facts({ freeCashFlowTtm: null }) }), "finances"), [12, 8]);
  });

  it("measures price against growth on a ratio scale", () => {
    // Gross profit 240M; EV 9.6B = 40x; at 50% growth 8 per ten points: nothing.
    equal(part(score({ facts: facts({ enterpriseValue: 9_600_000_000 }) }), "value"), [0, 0]);
    // Half the logarithmic way: sqrt(8) per ten points of growth.
    closeTo(part(score({ facts: facts({ enterpriseValue: 240_000_000 * 5 * Math.sqrt(8) }) }), "value")[0], 10, 3);
    equal(part(score({ facts: facts({ salesGrowthTtmPct: -5 }) }), "value"), [0, 0]);
    equal(part(score({ facts: facts({ grossMarginPct: null }) }), "value"), [0, 20]);
    // Growth above 100% is not taken as lasting.
    closeTo(priceForGrowth(facts({ salesGrowthTtmPct: 400 })) ?? 0, 1_000_000_000 / 240_000_000 / 10, 9);
    isNull(priceForGrowth(facts({ enterpriseValue: null })));
  });

  it("falls back to three months of strength for a young stock", () => {
    // 10 ahead of the market: half of 7.5; 10 ahead of the theme's three-month median of 0: two thirds of 7.5.
    equal(part(score({ price: price({ excessLongPct: null }) }), "strength"), [8.75, 0]);
    equal(part(score({ price: price({ excessLongPct: null, excessShortPct: null }) }), "strength"), [0, 15]);
    equal(part(score({ price: null }), "strength"), [0, 15]);
  });

  it("takes points away for new shares", () => {
    equal(part(score({ facts: facts({ shareCountGrowthPct: 5.5 }) }), "risk"), [2.5, 5]);
    equal(part(score({ facts: facts({ shareCountGrowthPct: 40 }) }), "risk"), [0, 5]);
    equal(part(score({ facts: facts({ shareCountGrowthPct: null }) }), "risk"), [0, 10]);
  });
});

describe("priceFacts", () => {
  const flat = daily(new Array<number>(260).fill(100));

  it("measures the last completed bar against its averages and the market", () => {
    // Flat at 100, then 120 on the last day.
    const stock = daily([...new Array<number>(259).fill(100), 120]);
    const p = priceFacts(stock, flat);
    closeTo(p?.sma200 ?? 0, 100.1, 9);
    closeTo(p?.aboveSma200Pct ?? 0, (120 / 100.1 - 1) * 100, 9);
    closeTo(p?.excessLongPct ?? 0, 20, 9);
    closeTo(p?.fromHighPct ?? 0, (1 / 1.01 - 1) * 100, 9);
  });

  it("compares the same two days even when the stock missed sessions", () => {
    const rising = daily(Array.from({ length: 260 }, (_, i) => 100 + i));
    // The stock did not trade on 50 of the last days, so its window reaches further back.
    const stock = daily(new Array<number>(260).fill(50)).filter((_, i) => i < 200 || i >= 250);
    const start = stock.length - 1 - LONG_WINDOW;
    const from = ((stock[start]?.time ?? 0) - SESSION_ZERO) / DAY;
    closeTo(priceFacts(stock, rising)?.excessLongPct ?? 0, -(359 / (100 + from) - 1) * 100, 9);
  });

  it("returns nothing for a stale price and blanks for a short history", () => {
    isNull(priceFacts(flat.slice(0, -1), flat));
    isNull(priceFacts([], flat));
    const young = priceFacts(flat.slice(-70), flat);
    equal([young?.sma200, young?.excessLongPct, young?.excessShortPct], [null, null, 0]);
  });
});
