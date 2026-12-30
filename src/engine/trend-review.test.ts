import { rejects } from "node:assert/strict";
import { describe, it } from "node:test";

import { DEFAULT_CONFIG } from "../config.ts";
import { equal, isNull } from "../core/testing.ts";
import type { AiAnswer, AiName, AiRequest } from "../data/ai.ts";
import type { Headline } from "../data/types.ts";
import { scoreCompany } from "./company-score.ts";
import { combinedSignals, type CompanyReview, type CompanyReviewInput, companyPayload, currentShape, pointsToCheck, reviewSignals, TrendAnalyst } from "./trend-review.ts";
import { facts, price } from "./trend-testing.ts";

const PAGE = "https://news.example/grow-auditor";
const headline: Headline = { id: "1", title: "Grow opens a plant", source: "Wire", published: Date.UTC(2026, 4, 20), url: "https://wire.example/plant", relatedSymbols: ["NASDAQ:GROW"] } as Headline;

const input = (earlierPoints: string[] = []): CompanyReviewInput => ({
  facts: facts(),
  price: price(),
  score: scoreCompany({ facts: facts(), price: price(), themeExcess: { longPct: 10, shortPct: 0 }, review: null }, DEFAULT_CONFIG.trends),
  label: "Buy",
  reasons: ["Every condition for a Buy is met"],
  theme: null,
  headlines: [headline],
  earlierPoints,
  dataAsOfDate: "2026-06-01",
  reviewDate: "2026-06-02",
});

const OUTPUT = {
  in_short: { what_it_does: "It sells software.", why_yes: "Sales grow fast.", why_not: "One customer is most of it.", watch: "Results in July." },
  earlier_points: [] as unknown[],
  verdict: "favours_it",
  outlook: "steady",
  positives: [{ text: "Opened a plant", source: "https://wire.example/plant" }],
  risks: [{ text: "One customer is 60% of sales", source: "https://never-seen.example" }],
  upcoming: [],
  serious_problems: [] as unknown[],
  insider_activity: "net_buying",
  insider_note: [{ text: "The CEO bought shares", source: PAGE }],
  breakers: ["Sales growth under 20%"],
  summary: "A growing company.",
};

function analyst(output: unknown, asked: AiRequest[] = [], ai: AiName = "claude"): TrendAnalyst {
  return new TrendAnalyst({
    ai,
    model: "a-model",
    effort: "medium",
    maxWebSearches: 4,
    connectionSearches: 4,
    ask: async (request): Promise<AiAnswer> => {
      asked.push(request);
      return { output, model: "claude-opus-5-6", queries: ["Grow Inc news"], pages: [PAGE], listPriceUsd: 0.1 };
    },
  });
}

describe("TrendAnalyst.review", () => {
  it("checks every source and keeps what the rules need", async () => {
    const asked: AiRequest[] = [];
    const r = await analyst(OUTPUT, asked).review(input());
    equal([r.positives[0]?.check, r.risks[0]?.check, r.insiderNote?.check, r.unverifiedCount], ["headline", "unverified", "search", 1]);
    equal(reviewSignals(r), { insiders: "net_buying", againstIt: false, seriousProblem: null, cameTrue: null });
    equal([r.ai, asked[0]?.model], ["claude", "a-model"]);
    equal(r.inShort, { whatItDoes: "It sells software.", whyYes: "Sales grow fast.", whyNot: "One customer is most of it.", watch: "Results in July." });
    equal([asked[0]?.maxWebSearches, asked[0]?.prompt.includes('"max_web_searches": 4')], [4, true]);
  });

  it("does not count insider buying whose page it never saw", async () => {
    const unproven = { ...OUTPUT, insider_note: [{ text: "The CEO bought shares", source: "https://never-seen.example" }] };
    equal((await analyst(unproven).review(input())).insiders, "not_found");
    equal((await analyst({ ...OUTPUT, insider_note: [] }).review(input())).insiders, "not_found");
  });

  it("lets only a proven serious problem say Sell; an unproven one still blocks a Buy", async () => {
    const problem = (source: string): unknown => ({ ...OUTPUT, serious_problems: [{ text: "The auditor resigned", source }] });
    equal(reviewSignals(await analyst(problem(PAGE)).review(input())), { insiders: "net_buying", againstIt: true, seriousProblem: "The auditor resigned", cameTrue: null });
    equal(reviewSignals(await analyst(problem("https://never-seen.example")).review(input())).seriousProblem, null);
    // "data" points at the engine's own figures, which cannot prove a news event.
    equal(reviewSignals(await analyst(problem("data")).review(input())), { insiders: "net_buying", againstIt: true, seriousProblem: null, cameTrue: null });
  });

  it("rejects an answer that does not fit", async () => {
    await rejects(analyst({ ...OUTPUT, verdict: "buy" }).review(input()), /verdict/);
    await rejects(analyst({ ...OUTPUT, summary: " " }).review(input()), /summary/);
    await rejects(analyst("text").review(input()), /not an object/);
    await rejects(analyst({ ...OUTPUT, in_short: { ...OUTPUT.in_short, why_not: "" } }).review(input()), /why_not/);
  });
});

describe('the "Get out if" points', () => {
  const EARLIER = ["Sales growth under 20%", "The main customer leaves"];
  const answers = (...points: unknown[]): unknown => ({ ...OUTPUT, earlier_points: points });
  const answer = (number: number, status: string, source = PAGE): unknown => ({ number, status, text: "What was found", source });

  it("are given to the next review, numbered", async () => {
    const asked: AiRequest[] = [];
    await analyst(OUTPUT, asked).review(input(EARLIER));
    const payload = companyPayload(input(EARLIER)) as { earlier_get_out_points: unknown };
    equal(payload.earlier_get_out_points, [{ number: 1, text: EARLIER[0] }, { number: 2, text: EARLIER[1] }]);
    equal(asked[0]?.prompt.includes("The main customer leaves"), true);
  });

  it("keep each answer with its own point, and one the AI skipped is not checked rather than fine", async () => {
    const r = await analyst(answers(answer(2, "not_happened"))).review(input(EARLIER));
    equal(r.breakerChecks.map((b) => [b.text, b.status]), [["Sales growth under 20%", "cannot_tell"], ["The main customer leaves", "not_happened"]]);
    equal(reviewSignals(r).againstIt, false);
  });

  it("say Sell only when the page that proves it was found; without one they still block a Buy", async () => {
    const signals = async (source: string) => reviewSignals(await analyst(answers(answer(1, "not_happened"), answer(2, "happened", source))).review(input(EARLIER)));
    equal(await signals(PAGE), { insiders: "net_buying", againstIt: true, seriousProblem: null, cameTrue: "The main customer leaves" });
    equal(await signals("https://never-seen.example"), { insiders: "net_buying", againstIt: true, seriousProblem: null, cameTrue: null });
    equal((await signals("data")).cameTrue, null);
  });

  it("ignore an answer about a point that does not exist, and reject an unknown status", async () => {
    const r = await analyst(answers(answer(7, "happened"))).review(input(EARLIER));
    equal(reviewSignals(r).cameTrue, null);
    await rejects(analyst(answers(answer(1, "maybe"))).review(input(EARLIER)), /earlier_points/);
  });

  it("stay on the list once they came true, and are at most three otherwise", async () => {
    const r = await analyst({ ...(answers(answer(2, "happened")) as object), breakers: ["A", "B", "C", "D"] }).review(input(EARLIER));
    equal(r.breakers, ["A", "B", "C"]);
    equal(pointsToCheck([r]), ["The main customer leaves", "A", "B", "C"]);
    equal(pointsToCheck([]), []);
  });

  it("are read from a review saved before they were checked", async () => {
    const { inShort: _short, breakerChecks: _checks, ...old } = await analyst(OUTPUT).review(input());
    const { review } = currentShape({ symbol: "GROW", review: old as CompanyReview });
    equal([review.inShort, review.breakerChecks, pointsToCheck([review]), reviewSignals(review).cameTrue], [null, [], ["Sales growth under 20%"], null]);
  });
});

describe("combinedSignals", () => {
  const by = (ai: AiName, over: object = {}): Promise<CompanyReview> => analyst({ ...OUTPUT, ...over }, [], ai).review(input());
  const problem = { serious_problems: [{ text: "The auditor resigned", source: PAGE }] };

  it("lets a warning from either AI count as much as one from both", async () => {
    const [calm, worried] = [await by("claude"), await by("codex", problem)];
    equal(combinedSignals([calm]), { insiders: "net_buying", againstIt: false, against: [], seriousProblem: null, cameTrue: null });
    equal(combinedSignals([calm, worried]), { insiders: "net_buying", againstIt: true, against: ["codex"], seriousProblem: "The auditor resigned", cameTrue: null });
    equal(combinedSignals([await by("claude", problem), worried])?.against, ["claude", "codex"]);
    isNull(combinedSignals([]));
  });

  it("takes the more worrying insider finding, and what one of them found over nothing", async () => {
    const insiders = async (a: string, b: string) => combinedSignals([await by("claude", { insider_activity: a }), await by("codex", { insider_activity: b })])?.insiders;
    equal([await insiders("net_buying", "heavy_selling"), await insiders("mixed_or_routine", "net_buying")], ["heavy_selling", "mixed_or_routine"]);
    equal([await insiders("not_found", "net_buying"), await insiders("not_found", "not_found")], ["net_buying", "not_found"]);
  });

  it("has the next review check the points of both, each once", async () => {
    equal(pointsToCheck([await by("claude"), await by("codex", { breakers: ["Sales growth under 20%", "A new rival"] })]), ["Sales growth under 20%", "A new rival"]);
  });
});

describe("TrendAnalyst.weekly", () => {
  it("checks the sources of a summary", async () => {
    const asked: AiRequest[] = [];
    const weekly = { headline: "Chips fell", changes: [{ text: "AI chips fell", source: PAGE }], watch: [{ text: "Micron reports", source: "https://never-seen.example" }], summary: "A quiet week." };
    const s = await analyst(weekly, asked).weekly({ themes: [] }, "2026-06-01");
    equal([s.changes[0]?.check, s.watch[0]?.check, s.unverifiedCount, s.asOfDate], ["search", "unverified", 1, "2026-06-01"]);
    equal(asked[0]?.maxWebSearches, 7);
  });
});

describe("companyPayload", () => {
  it("carries the figures and the engine's judgement as they are", () => {
    const p = companyPayload(input()) as { engine: { label: string; score_out_of_100: number }; recent_headlines: Array<{ url: string }>; figures: Record<string, unknown> };
    equal([p.engine.label, p.engine.score_out_of_100, p.recent_headlines[0]?.url, p.figures.sales_growth_last_quarter_pct], ["Buy", 85, "https://wire.example/plant", 60]);
  });
});
