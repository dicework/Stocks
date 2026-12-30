import { describe, it } from "node:test";

import { DEFAULT_CONFIG } from "../config.ts";
import { equal } from "../core/testing.ts";
import { growthDropped, type LabelInput, type LabelResult, labelCompany, nextReview } from "./trend-label.ts";
import { facts, price, SESSION_ZERO } from "./trend-testing.ts";

const T = DEFAULT_CONFIG.trends;
const DAY = 86_400_000;
const NOW = SESSION_ZERO;
const label = (over: Partial<LabelInput> = {}): LabelResult =>
  labelCompany({ facts: facts(), price: price(), score: 80, stage: "growing", review: null, owned: null, ...over }, T, NOW);
const owned = { stop: 90, stopHit: null };
const clean = { againstIt: false, against: [], seriousProblem: null, cameTrue: null };

describe("labelCompany: not held", () => {
  it("is Buy only when every condition is met", () => {
    equal(label().label, "buy");
    equal(label({ stage: "early", score: 70, review: clean }).label, "buy");
    equal(label().warnings.length, 1);
    equal(label({ review: clean }).warnings, []);
  });

  it("is Wait when one is missing, and names it", () => {
    const missing: Array<[Partial<LabelInput>, RegExp]> = [
      [{ score: 69 }, /score is 69/],
      [{ stage: "crowded" }, /theme is Crowded/],
      [{ stage: "fading" }, /theme is Fading/],
      [{ stage: "unknown" }, /Too few companies in its theme/],
      [{ price: price({ aboveSma200Pct: -2 }) }, /2% below its 200-day/],
      [{ price: price({ aboveSma200Pct: 41 }) }, /run up too far, 41% above/],
      [{ price: price({ aboveSma200Pct: null, sma200: null }) }, /listed too recently/],
      [{ facts: facts({ earningsDate: NOW + 4 * DAY }) }, /reports on 2026-06-05/],
      [{ facts: facts({ earningsDate: null }) }, /next report is unknown/],
      [{ facts: facts({ salesGrowthQuarterPct: 5, salesGrowthPriorQuarterPct: 40 }) }, /from 40% to 5%/],
      [{ review: { againstIt: true, against: ["codex"], seriousProblem: null, cameTrue: null } }, /^Codex's review argues against it$/],
      [{ review: { againstIt: true, against: ["claude", "codex"], seriousProblem: null, cameTrue: null } }, /^Claude's and Codex's reviews argue against it$/],
      [{ review: { againstIt: true, against: ["claude"], seriousProblem: null, cameTrue: "The main customer leaves." } }, /"Get out if" point came true: The main customer leaves$/],
    ];
    for (const [over, reason] of missing) {
      const r = label(over);
      equal([r.label, r.reasons.length, reason.test(r.reasons[0] ?? "")], ["wait", 1, true]);
    }
  });

  it("accepts a stock whose last report is out and the next is not scheduled yet", () => {
    equal(label({ facts: facts({ earningsDate: NOW - DAY }) }).label, "buy");
    equal(label({ facts: facts({ earningsDate: NOW + 5.5 * DAY }) }).label, "buy");
  });

  it("is Pass when the score is too low to wait for, and undecided without a price", () => {
    equal(label({ score: 44.9 }).label, "pass");
    equal(label({ score: 45 }).label, "wait");
    equal(label({ price: null }).label, "unknown");
  });
});

describe("labelCompany: held", () => {
  it("is Hold while the trend and sales are healthy, even when it is no longer a Buy", () => {
    equal(label({ owned }).label, "hold");
    equal(label({ owned, score: 30, stage: "crowded", price: price({ aboveSma200Pct: 90 }) }).label, "hold");
  });

  it("is Sell when an exit rule is met", () => {
    const exits: Array<[Partial<LabelInput>, RegExp]> = [
      [{ owned: { stop: 90, stopHit: "2026-05-20" } }, /stop of \$90\.00 on 2026-05-20/],
      [{ owned: { stop: 110, stopHit: null } }, /at or below your stop/],
      [{ price: price({ close: 99 }) }, /below its 200-day average/],
      [{ facts: facts({ salesGrowthQuarterPct: 5, salesGrowthPriorQuarterPct: 40 }) }, /^Sales growth dropped sharply/],
      [{ review: { againstIt: true, against: ["claude"], seriousProblem: "The auditor resigned", cameTrue: null } }, /auditor resigned/],
      [{ review: { againstIt: true, against: ["claude"], seriousProblem: null, cameTrue: "The main customer leaves" } }, /^A "Get out if" point came true: The main customer leaves$/],
    ];
    for (const [over, reason] of exits) {
      const r = label({ owned, ...over });
      equal([r.label, r.reasons.length, reason.test(r.reasons[0] ?? "")], ["sell", 1, true]);
    }
  });

  it("does not sell on a review without a proven serious problem, but says so", () => {
    const r = label({ owned, review: { againstIt: true, against: ["claude"], seriousProblem: null, cameTrue: null } });
    equal([r.label, r.warnings.length], ["hold", 1]);
  });

  it("does not watch a stop that a stock split made meaningless, and warns", () => {
    const r = label({ owned: { stop: null, stopHit: null } });
    equal([r.label, /stock split/.test(r.warnings[0] ?? "")], ["hold", true]);
  });

  it("warns when a rule cannot be checked, and still sells on the stop without a price", () => {
    equal(label({ owned, price: price({ sma200: null, aboveSma200Pct: null }) }).warnings.length, 1);
    equal(label({ owned, price: null }).label, "unknown");
    equal(label({ owned: { stop: 90, stopHit: "2026-05-20" }, price: null }).label, "sell");
  });
});

describe("growthDropped", () => {
  it("needs weak growth, more than halved, and a real fall", () => {
    const dropped = (now: number | null, before: number | null): boolean => growthDropped(facts({ salesGrowthQuarterPct: now, salesGrowthPriorQuarterPct: before }), T.exit);
    equal([dropped(5, 40), dropped(-3, 8), dropped(-20, -5)], [true, true, true]);
    // Fast growth settling, a slow company staying slow, a small dip, and no data.
    equal([dropped(100, 380), dropped(6, 9), dropped(4, 12), dropped(null, 40), dropped(5, null)], [false, false, false, false, false]);
  });
});

describe("nextReview", () => {
  it("is a week on, or the day after an earnings report that comes sooner", () => {
    equal(nextReview(facts(), T, NOW, NOW).date, "2026-06-08");
    equal(nextReview(facts({ earningsDate: NOW + 3 * DAY }), T, NOW, NOW).date, "2026-06-05");
    equal(nextReview(facts({ earningsDate: NOW + 6.5 * DAY }), T, NOW, NOW).date, "2026-06-08");
    equal(nextReview(facts({ earningsDate: null }), T, NOW, NOW).date, "2026-06-08");
  });
});
