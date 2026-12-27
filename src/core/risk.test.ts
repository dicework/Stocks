import { describe, it } from "node:test";

import {
  planStop,
  planTarget,
  rMultiple,
  rewardToRisk,
  riskPerShare,
  sizePosition,
  type SizingInput,
} from "./risk.ts";
import { closeTo, equal, greaterThan, lessThan, notNull, throwsMatching } from "./testing.ts";

/** A deliberately unconstrained baseline: only the per-trade risk rule can bind. */
const base: SizingInput = {
  equity: 10_000,
  riskPerTradePct: 1,
  entry: 100,
  stop: 95,
  side: "long",
  maxPositionPct: 100,
  maxPortfolioHeatPct: 100,
  currentHeatPct: 0,
  advDollar: 1_000_000_000,
  maxAdvParticipationPct: 100,
};

describe("riskPerShare", () => {
  it("is entry minus stop for a long", () => {
    closeTo(riskPerShare(100, 95, "long"), 5, 12);
  });

  it("is stop minus entry for a short", () => {
    closeTo(riskPerShare(100, 105, "short"), 5, 12);
  });

  it("rejects a long stop above entry", () => {
    throwsMatching(() => riskPerShare(100, 105, "long"), /wrong side/);
  });

  it("rejects a short stop below entry", () => {
    throwsMatching(() => riskPerShare(100, 95, "short"), /wrong side/);
  });

  it("rejects a stop equal to entry", () => {
    throwsMatching(() => riskPerShare(100, 100, "long"), /wrong side/);
  });
});

describe("sizePosition", () => {
  it("solves the worked example: 1% of 10,000 over a 5-point stop is 20 shares", () => {
    const result = sizePosition(base);
    equal(result.shares, 20);
    closeTo(result.riskAmount, 100, 12);
    closeTo(result.riskPct, 1, 12);
    closeTo(result.notional, 2_000, 12);
    equal(result.constraint, "risk");
  });

  it("never risks more than the budget after flooring to whole shares", () => {
    // 100 dollars over a 3-point stop is 33.33 shares, which must floor to 33.
    const result = sizePosition({ ...base, stop: 97 });
    equal(result.shares, 33);
    closeTo(result.riskAmount, 99, 12);
    lessThan(result.riskAmount, 100.000001);
  });

  it("binds on position concentration when the stop is tight", () => {
    // A 1-point stop allows 100 shares on risk, but 20% of equity is only 20 shares.
    const result = sizePosition({ ...base, stop: 99, maxPositionPct: 20 });
    equal(result.shares, 20);
    equal(result.constraint, "position");
    closeTo(result.notional, 2_000, 12);
  });

  it("binds on liquidity when the symbol is thin", () => {
    // 1% of a 100,000 dollar ADV is 1,000 dollars, which is 10 shares at 100.
    const result = sizePosition({ ...base, advDollar: 100_000, maxAdvParticipationPct: 1 });
    equal(result.shares, 10);
    equal(result.constraint, "liquidity");
  });

  it("binds on remaining portfolio heat", () => {
    // A 5% heat cap with 4.5% already open leaves 0.5%, i.e. half the normal size.
    const result = sizePosition({ ...base, maxPortfolioHeatPct: 5, currentHeatPct: 4.5 });
    equal(result.shares, 10);
    equal(result.constraint, "heat");
    closeTo(result.riskPct, 0.5, 12);
  });

  it("rejects the trade when the heat budget is exhausted", () => {
    const result = sizePosition({ ...base, maxPortfolioHeatPct: 5, currentHeatPct: 5 });
    equal(result.shares, 0);
    notNull(result.rejectedReason);
  });

  it("rejects the trade when one share costs more than the caps allow", () => {
    const result = sizePosition({ ...base, equity: 100, entry: 5_000, stop: 4_000 });
    equal(result.shares, 0);
    notNull(result.rejectedReason);
  });

  it("respects a lot size", () => {
    // 100 dollars over a 4-point stop is 25 shares, floored to two whole lots of 10.
    equal(sizePosition({ ...base, stop: 96, lotSize: 10 }).shares, 20);
  });

  it("sizes shorts off the same risk budget", () => {
    const result = sizePosition({ ...base, entry: 100, stop: 105, side: "short" });
    equal(result.shares, 20);
    closeTo(result.riskAmount, 100, 12);
  });

  it("rejects invalid inputs rather than guessing", () => {
    throwsMatching(() => sizePosition({ ...base, equity: 0 }), /equity/);
    throwsMatching(() => sizePosition({ ...base, riskPerTradePct: -1 }), /riskPerTradePct/);
    throwsMatching(() => sizePosition({ ...base, currentHeatPct: -1 }), /currentHeatPct/);
  });

  it("scales the position cap with leverage but not the risk", () => {
    // A 1-point stop: risk alone would allow 100 shares.
    const cash = sizePosition({ ...base, stop: 99, maxPositionPct: 20 });
    const margin = sizePosition({ ...base, stop: 99, maxPositionPct: 20, leverage: 2 });
    equal(cash.shares, 20);
    equal(margin.shares, 40);
    equal(margin.constraint, "position");
    // Twice the dollars, and still inside the 1% risk budget.
    closeTo(margin.notional, 4_000, 12);
    lessThan(margin.riskAmount, 100.000001);
  });

  it("leaves the risk-bound size unchanged by leverage", () => {
    equal(sizePosition({ ...base, leverage: 4 }).shares, sizePosition(base).shares);
  });

  it("binds on the buying power left after open positions", () => {
    const result = sizePosition({ ...base, buyingPowerLeft: 1_500 });
    equal(result.shares, 15);
    equal(result.constraint, "buying-power");
  });

  it("rejects leverage below 1", () => {
    throwsMatching(() => sizePosition({ ...base, leverage: 0.5 }), /leverage/);
  });

  it("never lets leverage push risk past the budget", () => {
    for (const leverage of [1, 1.5, 2, 3, 4]) {
      for (let stop = 90; stop < 100; stop += 0.29) {
        lessThan(sizePosition({ ...base, stop, leverage, maxPositionPct: 25 }).riskPct, 1.0000001);
      }
    }
  });

  it("realised risk never exceeds the requested budget across many stop distances", () => {
    for (let stop = 80; stop < 100; stop += 0.37) {
      const result = sizePosition({ ...base, stop });
      lessThan(result.riskPct, 1.0000001);
    }
  });
});

describe("rewardToRisk", () => {
  it("counts the target in units of risk", () => {
    closeTo(rewardToRisk(100, 95, 115, "long"), 3, 12);
    closeTo(rewardToRisk(100, 105, 85, "short"), 3, 12);
  });
});

describe("rMultiple", () => {
  it("is -1 when the stop is hit exactly", () => {
    closeTo(rMultiple(100, 95, 95, "long"), -1, 12);
    closeTo(rMultiple(100, 105, 105, "short"), -1, 12);
  });

  it("is 0 at breakeven", () => {
    closeTo(rMultiple(100, 95, 100, "long"), 0, 12);
  });

  it("is +2 at twice the risk", () => {
    closeTo(rMultiple(100, 95, 110, "long"), 2, 12);
    closeTo(rMultiple(100, 105, 90, "short"), 2, 12);
  });
});

describe("planStop", () => {
  it("falls back to an ATR multiple without a structure level", () => {
    const plan = planStop({ entry: 100, atr: 2, side: "long", atrMultiple: 2 });
    closeTo(plan.stop, 96, 12);
    equal(plan.basis, "atr");
    closeTo(plan.distancePct, 4, 12);
  });

  it("uses a nearby swing level when it is tighter than the ATR stop", () => {
    const plan = planStop({
      entry: 100,
      atr: 2,
      side: "long",
      structureLevel: 98,
      structureBufferAtr: 0.25,
      atrMultiple: 2,
    });
    // 98 - 0.25*2 = 97.5, tighter than the 96 ATR stop.
    closeTo(plan.stop, 97.5, 12);
    equal(plan.basis, "structure");
  });

  it("ignores a swing level that is further away than the ATR stop", () => {
    const plan = planStop({ entry: 100, atr: 2, side: "long", structureLevel: 90, atrMultiple: 2 });
    closeTo(plan.stop, 96, 12);
    equal(plan.basis, "atr");
  });

  it("keeps a wider swing level when the trade depends on it holding, still within the cap", () => {
    const wider = planStop({ entry: 100, atr: 2, side: "long", structureLevel: 93, atrMultiple: 2, structurePreference: "always" });
    // 93 - 0.25*2 = 92.5, below the 96 ATR stop but kept.
    closeTo(wider.stop, 92.5, 12);
    equal(wider.basis, "structure");
    const capped = planStop({ entry: 100, atr: 2, side: "long", structureLevel: 80, atrMultiple: 2, maxStopPct: 12, structurePreference: "always" });
    closeTo(capped.stop, 88, 12);
    equal(capped.basis, "max-distance");
  });

  it("caps a stop that would sit too far from entry", () => {
    const plan = planStop({ entry: 100, atr: 20, side: "long", atrMultiple: 2, maxStopPct: 12 });
    closeTo(plan.stop, 88, 12);
    equal(plan.basis, "max-distance");
    closeTo(plan.distancePct, 12, 12);
  });

  it("mirrors for shorts", () => {
    closeTo(planStop({ entry: 100, atr: 2, side: "short", atrMultiple: 2 }).stop, 104, 12);
  });

  it("always produces a stop on the correct side of entry", () => {
    for (let atrValue = 0; atrValue < 30; atrValue += 1.3) {
      lessThan(planStop({ entry: 100, atr: atrValue, side: "long" }).stop, 100);
      greaterThan(planStop({ entry: 100, atr: atrValue, side: "short" }).stop, 100);
    }
  });
});

describe("planTarget", () => {
  it("projects the requested R multiple with clear air ahead", () => {
    const plan = planTarget(100, 95, "long", 3);
    closeTo(plan.target, 115, 12);
    closeTo(plan.rr, 3, 12);
    equal(plan.cappedByStructure, false);
  });

  it("pulls the target inside a level that blocks the way", () => {
    const plan = planTarget(100, 95, "long", 3, 110, 0.5);
    closeTo(plan.target, 109.45, 12);
    equal(plan.cappedByStructure, true);
    lessThan(plan.rr, 3);
  });

  it("ignores a level that is already beyond the projected target", () => {
    const plan = planTarget(100, 95, "long", 2, 130);
    closeTo(plan.target, 110, 12);
    equal(plan.cappedByStructure, false);
  });

  it("ignores a level that sits below entry for a long", () => {
    const plan = planTarget(100, 95, "long", 2, 99);
    closeTo(plan.target, 110, 12);
    equal(plan.cappedByStructure, false);
  });

  it("reports the exact requested multiple when uncapped, with no rounding shortfall", () => {
    // Regression: recomputing (target - entry) / risk gave 1.9999999999999996 for
    // about 3% of entry/stop pairs, which failed a 2R minimum.
    for (let entry = 10; entry < 500; entry += 0.37) {
      for (let distance = 0.2; distance < 20; distance += 0.53) {
        const stop = entry - distance;
        if (stop <= 0) continue;
        equal(planTarget(entry, stop, "long", 2).rr, 2);
      }
    }
  });
});

describe("planStop minimum distance", () => {
  it("pushes a stop out to the floor when the ATR is tiny", () => {
    const plan = planStop({ entry: 100, atr: 0.01, side: "long", atrMultiple: 2, minStopPct: 0.5 });
    closeTo(plan.stop, 99.5, 12);
    equal(plan.basis, "min-distance");
  });

  it("rejects a floor that is not below the cap", () => {
    throwsMatching(
      () => planStop({ entry: 100, atr: 1, side: "long", minStopPct: 15, maxStopPct: 12 }),
      /must be below/,
    );
  });
});
