import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { configFor, DEFAULT_CONFIG, type DipConfig } from "../config.ts";
import type { Bar } from "../core/indicators.ts";
import { closeTo, equal, inRange, notNull } from "../core/testing.ts";
import type { Fundamentals } from "../data/types.ts";
import { buildPlan, decide, type DecisionInput, type PortfolioState } from "./decision.ts";
import { analyzeDip, analyzeDipAt, prepareDip } from "./dip.ts";
import type { JevAssessment } from "./jev.ts";
import { prepareTechnical, type TechnicalResult } from "./technical.ts";

const DAY = 86_400_000;
const T0 = Date.UTC(2024, 0, 2, 14, 30);
const technical = DEFAULT_CONFIG.technical;
/** Most cases exercise the confirmed entry; the default and the others are tested on their own. */
const dip: DipConfig = { ...DEFAULT_CONFIG.dip, trigger: "reversal-day" };

function bar(i: number, open: number, close: number, volume = 1_500_000): Bar {
  return { time: T0 + i * DAY, open, high: Math.max(open, close) * 1.002, low: Math.min(open, close) * 0.998, close, volume };
}

/** A steady leader, up 0.4% a day, followed by `moves`: each one day's change, close to close. */
function leader(moves: number[], from: Bar[] = []): Bar[] {
  const bars = [...from];
  let price = bars.length === 0 ? 50 : (bars[bars.length - 1] as Bar).close;
  const step = (change: number): void => {
    const next = price * (1 + change);
    bars.push(bar(bars.length, price, next));
    price = next;
  };
  if (from.length === 0) for (let i = 0; i < 300; i++) step(0.004);
  for (const m of moves) step(m);
  return bars;
}

/** One more day that closes 1% above the previous day's high, on heavier volume. */
function reversal(bars: Bar[]): Bar[] {
  const previous = bars[bars.length - 1] as Bar;
  return [...bars, bar(bars.length, previous.close, previous.high * 1.01, 2_500_000)];
}

const correction = leader(Array<number>(8).fill(-0.02));
const turned = reversal(correction);
const analyze = (bars: Bar[], config: DipConfig = dip): TechnicalResult => notNull(analyzeDip("TEST", bars, null, technical, config));

describe("analyzeDip", () => {
  it("buys the first close above the previous day's high after an oversold correction in a leader", () => {
    const r = analyze(turned);
    equal(r.setup.type, "dip");
    equal(r.setup.description.includes("oversold 1 day ago"), true);
    closeTo(r.snapshot.support, Math.min(...turned.slice(-dip.lowLookback).map((b) => b.low)), 9);
  });

  it("waits while the correction has not turned", () => {
    const r = analyze(correction);
    equal(r.setup.type, "correcting");
    // Eight 2% falls: a low about 15.3% under the high.
    equal(r.setup.description.startsWith("In a correction, 15.3% below its recent high"), true);
  });

  it("leaves an ordinary pullback to the momentum list", () => {
    const r = analyze(reversal(leader([-0.01, -0.01, -0.01])));
    equal(r.setup.type, "none");
    equal(r.setup.description.includes("ordinary pullback"), true);
  });

  it("refuses a fall deeper than a healthy correction", () => {
    equal(analyze(reversal(leader(Array<number>(12).fill(-0.03)))).setup.type, "none");
  });

  it("refuses a stock whose recent high is well below its 52-week high", () => {
    const r = analyze(turned, { ...dip, highLookback: 5 });
    equal(r.setup.type, "none");
    equal(r.setup.description.includes("not a leader"), true);
  });

  it("by default buys the oversold close itself, with the volatility stop since its low may still be forming", () => {
    equal(DEFAULT_CONFIG.dip.trigger, "oversold-close");
    const r = analyze(correction, DEFAULT_CONFIG.dip);
    equal(r.setup.type, "dip");
    equal(r.setup.description.includes("closed deeply oversold"), true);
    equal(r.snapshot.support, null);
    // Two days into the fall it is still an ordinary pullback, not a correction.
    equal(analyze(correction.slice(0, -6), DEFAULT_CONFIG.dip).setup.type, "none");
  });

  it("buys the close back above the fast average after a correction, not the day before", () => {
    const reclaim: DipConfig = { ...dip, trigger: "reclaim-fast" };
    // Three 3% rises leave it just under its 20-day average; the fourth closes above.
    equal(analyze(leader([0.03, 0.03, 0.03], correction), reclaim).setup.type, "correcting");
    const r = analyze(leader([0.03, 0.03, 0.03, 0.03], correction), reclaim);
    equal(r.setup.type, "dip");
    equal(r.setup.description.includes("back above its 20-day average"), true);
  });

  it("never reads a bar after the one it is asked about", () => {
    const longer = leader(Array<number>(30).fill(0.01), turned);
    const asOf = turned.length - 1;
    const replayed = analyzeDipAt("TEST", longer, prepareTechnical(longer, technical), prepareDip(longer, dip), null, technical, dip, asOf);
    assert.deepStrictEqual(replayed, analyzeDip("TEST", turned, null, technical, dip));
  });

  it("keeps the score within 0-100 as the sum of its factors", () => {
    const r = analyze(turned);
    inRange(r.score, 0, 100);
    closeTo(r.score, r.factors.reduce((a, f) => a + f.contribution, 0), 9);
    closeTo(r.factors.reduce((a, f) => a + f.weight, 0), 1, 12);
  });
});

describe("the correction plan", () => {
  const rules = configFor(DEFAULT_CONFIG, "dip");
  const empty: PortfolioState = {
    equity: 10_000, currentHeatPct: 0, openPositions: 0, heldSymbols: new Set(), openNotional: 0, industryCounts: new Map(), sectorCounts: new Map(),
  };
  const input = (result: TechnicalResult): DecisionInput => ({
    fundamentals: { symbol: "TEST", industry: null, sector: null, earningsDate: null } as unknown as Fundamentals,
    technical: result,
    filters: { passed: true, gates: [], failures: [] },
    jev: null,
    regime: "healthy",
    portfolio: empty,
    now: T0 + 400 * DAY,
  });

  it("puts the stop just under the correction's low, even when that is wider than the volatility stop", () => {
    const r = analyze(turned);
    const plan = buildPlan(r, rules, "healthy", empty);
    equal(plan.stopBasis, "structure");
    closeTo(plan.stop, (r.snapshot.support as number) - rules.risk.structureBufferAtr * r.snapshot.atr, 9);
  });

  it("buys the turn once the news is clear, and watches the correction until then", () => {
    const clear: JevAssessment = {
      model: "jev-test", headlineCount: 3, articlesRead: 3, probabilities: {}, detected: [], flagged: false, evidence: {}, inputTokens: 100,
    };
    equal(decide({ ...input(analyze(turned)), jev: clear }, rules).status, "ready");
    // Fail closed: without a news check the turn waits.
    equal(decide(input(analyze(turned)), rules).reasons[0], "Jev has not checked its news; read it before buying");
    const waiting = decide({ ...input(analyze(correction)), jev: clear }, rules);
    equal(waiting.status, "watch");
    equal(waiting.reasons[0]?.startsWith("In a correction"), true);
  });

  it("lets Jev decide on this list by its own switch, whatever the momentum list's", () => {
    const shadowMomentum = { ...DEFAULT_CONFIG, funnel: { ...DEFAULT_CONFIG.funnel, jevAffectsRanking: false } };
    equal(configFor(shadowMomentum, "dip").funnel.jevAffectsRanking, true);
    equal(configFor({ ...shadowMomentum, dip: { ...DEFAULT_CONFIG.dip, jevDecides: false } }, "dip").funnel.jevAffectsRanking, false);
    equal(configFor(shadowMomentum, "momentum").funnel.jevAffectsRanking, false);
  });

  it("sizes with its own account, never the momentum account's", () => {
    const own = { ...DEFAULT_CONFIG, dipRisk: { ...DEFAULT_CONFIG.dipRisk, equity: 7_000, riskPerTradePct: 5, maxOpenPositions: 10, targetR: [4, 5.5] as [number, number] } };
    equal(configFor(own, "dip").risk, own.dipRisk);
    equal(configFor(own, "momentum").risk, DEFAULT_CONFIG.risk);
  });

  it("asks the dip list only for the long-term uptrend, and reads a month of news", () => {
    equal(rules.hardFilters.requireAboveSma, [technical.smaPeriods.slow]);
    equal(rules.news.lookbackDays, dip.newsLookbackDays);
    equal(configFor(DEFAULT_CONFIG, "momentum"), DEFAULT_CONFIG);
  });
});
