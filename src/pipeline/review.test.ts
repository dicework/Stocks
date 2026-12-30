import { describe, it } from "node:test";

import { equal, lessThan, throwsMatching } from "../core/testing.ts";
import type { AiName } from "../data/ai.ts";
import type { Fundamentals } from "../data/types.ts";
import type { Decision } from "../engine/decision.ts";
import type { DeepAnalysis } from "../engine/deep-analysis.ts";
import { addSignal, emptyJournal } from "../journal/journal.ts";
import { findCandidate, pickForReview, reviewInBatches, type SavedReview, tagJournalWithReview, withSavedReviews } from "./review.ts";
import type { Candidate, ScanResult } from "./scan.ts";

const DAY = 86_400_000;
const SCANNED = Date.UTC(2026, 8, 21, 21);

const plan = {
  entry: 100, maxEntry: 101, stop: 96, stopBasis: "atr" as const, stopDistancePct: 4, target1: 108, target2: 114,
  rewardToRisk1: 2, rewardToRisk2: 3.5, targetCappedByStructure: false, shares: 19, positionValue: 1919,
  riskAmount: 95, riskPct: 0.95, sizingConstraint: "position" as const, sizingRejected: null, marginUsd: 0,
};

function decision(status: Decision["status"], rankScore: number): Decision {
  return { status, headline: `${status} headline`, reasons: [`${status} reason`], warnings: [], plan: status === "avoid" ? null : plan, rankScore };
}

function candidate(symbol: string, status: Decision["status"], rankScore: number): Candidate {
  const d = decision(status, rankScore);
  return {
    fundamentals: { symbol, providerSymbol: `NASDAQ:${symbol}` } as Fundamentals,
    broker: null,
    technical: { symbol } as Candidate["technical"],
    filters: { passed: status !== "avoid", gates: [], failures: [] },
    headlines: null,
    jev: null,
    reviews: [],
    scanDecision: d,
    decision: d,
  };
}

function scan(candidates: Candidate[]): ScanResult {
  return {
    candidates,
    asOfDate: "2026-09-21",
    generatedAt: SCANNED,
    funnel: { screened: 3, passedFundamentals: 3, analyzed: 3, passedTechnical: 3, sentToJev: 0, ready: 2, watch: 1, avoid: 0 },
  } as ScanResult;
}

function review(verdict: DeepAnalysis["verdict"], analyzedAt = 0, ai?: AiName): DeepAnalysis {
  return {
    ...(ai === undefined ? {} : { ai }),
    verdict, conviction: 4, businessQuality: "strong", growthOutlook: "steady", valuation: "reasonable",
    catalysts: [], risks: [], thesisBreakers: [], upcomingEvents: [], summary: "Guidance was cut.",
    standout: false, searchQueries: [], pagesFound: 0, unverifiedCount: 0, model: "claude-opus-5", costUsd: 0.2, webSearches: 2, analyzedAt,
  };
}

const saved = (symbol: string, scanDate: string, r: DeepAnalysis): SavedReview => ({ symbol, scanDate, review: r });

const base = scan([candidate("AAA", "ready", 90), candidate("BBB", "ready", 80), candidate("CCC", "watch", 70)]);

describe("withSavedReviews", () => {
  it("applies a review of this scan: a rejected buy moves to the avoid group and the counts follow", () => {
    const updated = withSavedReviews(base, [saved("AAA", "2026-09-21", review("argues_against", SCANNED + 60_000))], 14);
    equal(
      updated.candidates.map((c) => `${c.fundamentals.symbol}:${c.decision.status}`),
      ["BBB:ready", "CCC:watch", "AAA:avoid"],
    );
    equal([updated.funnel.ready, updated.funnel.watch, updated.funnel.avoid], [1, 1, 1]);
    equal(updated.candidates[2]?.reviews.map((r) => [r.review.verdict, r.scanDate, r.counts]), [["argues_against", "2026-09-21", true]]);
    equal(updated.candidates[2]?.decision.headline, "Skip AAA: Claude's review argues against it");
  });

  it("uses each stock's newest review, always applied to the scan's own decision", () => {
    const both = [saved("AAA", "2026-09-21", review("supports_trade", SCANNED + 2)), saved("AAA", "2026-09-21", review("argues_against", SCANNED + 1))];
    const aaa = findCandidate(withSavedReviews(base, both, 14), "AAA");
    equal(aaa.reviews[0]?.review.verdict, "supports_trade");
    equal(aaa.decision.status, "ready");
    equal(aaa.scanDecision, base.candidates[0]?.scanDecision);
  });

  it("keeps one review of each AI side by side, whichever came last", () => {
    const answers = [saved("AAA", "2026-09-21", review("argues_against", SCANNED + 3, "codex")), saved("AAA", "2026-09-21", review("supports_trade", SCANNED + 5))];
    const aaa = findCandidate(withSavedReviews(base, answers, 14), "AAA");
    equal(aaa.reviews.map((r) => [r.review.ai ?? "claude", r.review.verdict]), [["claude", "supports_trade"], ["codex", "argues_against"]]);
    equal([aaa.decision.status, aaa.decision.headline], ["avoid", "Skip AAA: Codex's review argues against it"]);
    // Codex looked again and no longer objects.
    const again = [...answers, saved("AAA", "2026-09-21", review("neutral", SCANNED + 9, "codex"))];
    equal(findCandidate(withSavedReviews(base, again, 14), "AAA").decision.status, "ready");
  });

  it("leaves stocks without a review untouched", () => {
    const updated = withSavedReviews(base, [saved("AAA", "2026-09-21", review("argues_against"))], 14);
    equal(findCandidate(updated, "BBB"), base.candidates[1]);
  });

  it("shows a review only with the list it was asked from", () => {
    const dipScan = { ...base, strategy: "dip" as const };
    const fromMomentum = saved("AAA", "2026-09-21", review("argues_against", SCANNED + 1));
    const fromDips: SavedReview = { ...saved("AAA", "2026-09-21", review("supports_trade", SCANNED + 2)), strategy: "dip" };
    equal(findCandidate(withSavedReviews(dipScan, [fromMomentum], 14), "AAA").reviews, []);
    equal(findCandidate(withSavedReviews(dipScan, [fromMomentum, fromDips], 14), "AAA").reviews[0]?.review.verdict, "supports_trade");
    // Reviews saved before there were two lists belong to the momentum list.
    equal(findCandidate(withSavedReviews(base, [fromMomentum, fromDips], 14), "AAA").reviews[0]?.review.verdict, "argues_against");
  });

  it("carries an earlier scan's review over, marked as earlier, counting only inside the window", () => {
    const recent = findCandidate(withSavedReviews(base, [saved("AAA", "2026-09-17", review("argues_against", SCANNED - 4 * DAY))], 14), "AAA");
    equal([recent.reviews[0]?.scanDate, recent.reviews[0]?.counts], ["2026-09-17", true]);
    equal(recent.decision.status, "avoid");
    equal(recent.decision.reasons[0], "An earlier Claude review argues against it: Guidance was cut.");

    const old = findCandidate(withSavedReviews(base, [saved("AAA", "2026-09-01", review("argues_against", SCANNED - 20 * DAY))], 14), "AAA");
    equal([old.reviews[0]?.scanDate, old.reviews[0]?.counts], ["2026-09-01", false]);
    equal(old.reviews[0]?.review.verdict, "argues_against");
    equal(old.decision, old.scanDecision);
  });
});

describe("findCandidate", () => {
  it("matches symbols case-insensitively", () => {
    equal(findCandidate(base, " bbb ").fundamentals.symbol, "BBB");
  });

  it("refuses a symbol that is not in the scan", () => {
    throwsMatching(() => findCandidate(base, "ZZZ"), /not in the latest scan/);
  });
});

describe("pickForReview", () => {
  const mixed = scan([
    candidate("AAA", "ready", 90),
    { ...candidate("BBB", "ready", 80), reviews: [{ scanDate: "2026-09-21", counts: true, review: review("supports_trade") }] },
    candidate("CCC", "watch", 70),
    candidate("DDD", "watch", 60),
    candidate("EEE", "avoid", 95),
  ]);

  const picked = (s: ScanResult, top: number): string[] => pickForReview(s, top, ["claude"]).map((p) => p.symbol);

  it("takes Buy then Watch in dashboard order, skipping stocks already reviewed", () => {
    equal(picked(mixed, 2), ["AAA"]);
    equal(picked(mixed, 3), ["AAA", "CCC"]);
  });

  it("asks only the AI that has not reviewed a stock for this scan yet", () => {
    equal(pickForReview(mixed, 2, ["claude", "codex"]), [{ symbol: "AAA", ais: ["claude", "codex"] }, { symbol: "BBB", ais: ["codex"] }]);
  });

  it("reviews again a stock whose review came from an earlier scan", () => {
    const carried = scan([{ ...candidate("BBB", "ready", 80), reviews: [{ scanDate: "2026-09-18", counts: true, review: review("supports_trade") }] }]);
    equal(picked(carried, 1), ["BBB"]);
  });

  it("never includes Not today, however many are asked for", () => {
    equal(picked(mixed, 50), ["AAA", "CCC", "DDD"]);
  });

  it("refuses a count that is not a positive whole number", () => {
    throwsMatching(() => picked(mixed, 0), /positive whole number/);
    throwsMatching(() => picked(mixed, 2.5), /positive whole number/);
  });
});

describe("reviewInBatches", () => {
  const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 1));

  it("keeps going after a failure", async () => {
    const result = await reviewInBatches(
      ["AAA", "BAD", "CCC"],
      async (s) => {
        await tick();
        if (s === "BAD") throw new Error("declined");
        return { answers: [review("neutral")], failed: [] };
      },
      { concurrency: 2, shouldStop: () => false, onProgress: () => {} },
    );
    equal([result.done, result.total, result.stopped], [3, 3, false]);
    equal(result.failed, [{ symbol: "BAD", message: "declined" }]);
  });

  it("counts a stock as done when only one AI answered, and says who did not", async () => {
    const result = await reviewInBatches(["AAA"], async () => ({ answers: [review("neutral")], failed: [{ ai: "codex", message: "limit used up" }] }), { concurrency: 2, shouldStop: () => false, onProgress: () => {} });
    equal([result.done, result.failed, result.partly], [1, [], [{ symbol: "AAA", ai: "codex", message: "limit used up" }]]);
  });

  it("starts nothing new once stopped, but lets running reviews finish", async () => {
    const started: string[] = [];
    let stop = false;
    let peak = 0;
    const result = await reviewInBatches(
      ["A", "B", "C", "D", "E"],
      async (s) => {
        started.push(s);
        if (s === "B") stop = true;
        await tick();
        return { answers: [review("neutral")], failed: [] };
      },
      { concurrency: 2, shouldStop: () => stop, onProgress: (p) => { peak = Math.max(peak, p.active.length); } },
    );
    equal(started, ["A", "B"]);
    equal([result.done, result.stopped, result.active.length], [2, true, 0]);
    lessThan(peak, 3);
  });
});

describe("tagJournalWithReview", () => {
  const signal = (scanDate: string) => ({
    symbol: "AAA", providerSymbol: "NASDAQ:AAA", industry: null, sector: null, signalTime: 1, plannedEntry: 100,
    maxEntry: 101, stop: 96, target: 108, shares: 19,
    context: { scanDate, score: 90, setup: "breakout" as const, jevNews: null, deepVerdict: null, deepConviction: null },
  });

  it("tags only the paper trade opened by the same scan", () => {
    const journal = addSignal(emptyJournal(10_000), signal("2026-09-21"));
    const tagged = tagJournalWithReview(journal, "AAA", "2026-09-21", review("argues_against"));
    equal(tagged.positions[0]?.context.deepVerdict, "argues_against");
    equal(tagged.positions[0]?.context.deepConviction, 4);
    equal(tagged.positions[0]?.status, "pending");

    const byBoth = tagJournalWithReview(tagged, "AAA", "2026-09-21", review("neutral", 0, "codex")).positions[0]?.context;
    equal([byBoth?.deepVerdict, byBoth?.codexVerdict, byBoth?.codexConviction], ["argues_against", "neutral", 4]);

    const other = tagJournalWithReview(journal, "AAA", "2026-09-18", review("argues_against"));
    equal(other.positions[0]?.context.deepVerdict, null);
  });
});
