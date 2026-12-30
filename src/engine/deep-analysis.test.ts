import { rejects } from "node:assert/strict";
import { describe, it } from "node:test";

import { equal, isNull, throwsMatching } from "../core/testing.ts";
import type { AiRequest } from "../data/ai.ts";
import type { Fundamentals, Headline } from "../data/types.ts";
import {
  buildReviewPayload,
  type DeepAnalysis,
  type DeepAnalysisInput,
  DeepAnalyst,
  groundSubmission,
  normalizeUrl,
  parseSubmission,
  type Research,
  type SourcedPoint,
  withPageChecks,
} from "./deep-analysis.ts";
import type { PageCheck } from "./source-check.ts";
import type { TechnicalResult, TechnicalSnapshot } from "./technical.ts";

const snapshot: TechnicalSnapshot = {
  symbol: "DINO",
  barIndex: 399,
  time: Date.UTC(2026, 8, 21, 13, 30),
  close: 109.29,
  smaFast: 105.59,
  smaMid: 95.6822,
  smaSlow: 68.5165,
  smaPeriods: { fast: 20, mid: 50, slow: 200 },
  lookbacks: { rsi: 14, atr: 14, relativeVolume: 20, momentum: 63, shortMomentum: 21, slope: 20 },
  smaMidSlopePct: 0.8346,
  rsi: 60.4427,
  atr: 4.6185,
  atrPct: 4.2259,
  relativeVolume: 1.3063,
  avgDollarVolume: 274_721_623,
  pctFrom52wHigh: -7.6865,
  macdHistogram: 0.1424,
  relativeStrengthPct: 59.7463,
  returnPct: 65.9933,
  shortReturnPct: 17.871,
  overextensionAtr: 0.8011,
  resistance: null,
  support: 91.38,
};

const technical = (s: TechnicalSnapshot = snapshot): TechnicalResult => ({
  symbol: "DINO",
  snapshot: s,
  setup: { type: "breakout", quality: 0.7, description: "near its high" },
  factors: [{ name: "trend", label: "Trend", score: 0.9, weight: 0.25, contribution: 22.46, detail: "stacked" }],
  score: 71.234,
});

const headline = (url: string | null, published = Date.UTC(2026, 8, 23, 2, 0)): Headline => ({
  id: null,
  title: "HF Sinclair sets earnings date",
  source: "Business Wire",
  published,
  relatedSymbols: ["NYSE:DINO"],
  url,
});

const fundamentals: Fundamentals = {
  symbol: "DINO",
  providerSymbol: "NYSE:DINO",
  isin: null,
  name: "HF Sinclair",
  exchange: "NYSE",
  sector: "Energy Minerals",
  industry: "Oil Refining/Marketing",
  price: 107.24,
  marketCap: 19.07e9,
  avgVolume: 2.57e6,
  epsGrowthFwdPct: 218.677,
  salesGrowthFwdPct: 26.885,
  epsGrowthNext5YPct: null,
  salesGrowthNext5YPct: null,
  fiscalYearReported: "2025",
  epsGrowthTtmPct: null,
  salesGrowthTtmPct: 16.255,
  grossMarginPct: 10.129,
  operatingMarginPct: 8.582,
  netMarginPct: 6.081,
  returnOnEquityPct: 19.41,
  debtToEquity: 0.3154,
  freeCashFlow: 2.31e9,
  peRatio: 10.235,
  forwardPeRatio: 6.651,
  pegRatio: null,
  priceTarget: 103.428571,
  earningsDate: Date.UTC(2026, 9, 29, 12),
  reference: null,
  asOf: Date.UTC(2026, 8, 22, 19),
};

function input(overrides: Partial<DeepAnalysisInput> = {}): DeepAnalysisInput {
  return {
    technical: technical(),
    fundamentals,
    decision: { status: "ready", reasons: ["Breakout"] },
    plan: { entry: 109.29, maxEntry: 111.599, stop: 100.05, stopBasis: "atr", target1: 127.77, target2: 137.01, rewardToRisk1: 2 },
    market: { symbol: "AMEX:SPY", regime: "healthy", pctFromSma: 8.456, smaPeriod: 200 },
    headlines: [headline("https://www.businesswire.com/news/dino")],
    dataAsOfDate: "2026-09-21",
    reviewDate: "2026-09-23",
    ...overrides,
  };
}

describe("buildReviewPayload", () => {
  it("carries the snapshot's values under labels built from its own periods", () => {
    const p = buildReviewPayload(input()) as Record<string, Record<string, unknown>>;
    const t = p.technical_engine as Record<string, unknown>;
    equal(t.sma_20d_usd, 105.59);
    equal(t.sma_50d_usd, 95.68);
    equal(t.sma_200d_usd, 68.52);
    equal(t.rsi_14, 60.4);
    equal(t.volume_vs_prior_20d_avg, 1.31);
    equal(t.return_63d_pct, 66);
    equal(t.return_21d_pct, 17.9);
    equal(t.excess_return_vs_market_63d_pct, 59.7);
    // Below the high is negative: the old name "pct_below" read the sign backwards.
    equal(t.pct_from_52w_high, -7.7);
    equal(t.nearest_support_usd, 91.38);
    isNull(t.nearest_resistance_usd as null);
    equal(p.data_as_of_date as unknown, "2026-09-21");
    equal(p.review_date as unknown, "2026-09-23");
    equal((p.risk_engine_plan as Record<string, unknown>).do_not_buy_above_usd, 111.6);
    const f = p.fundamentals as Record<string, unknown>;
    equal(f.next_earnings_date, "2026-10-29");
    equal(f.eps_growth_this_fiscal_year_est_pct, 218.7);
    isNull(f.eps_growth_trailing_12m_pct as null);
    equal(f.pe_this_fiscal_year_est, 6.7);

    const changed = { ...snapshot, smaPeriods: { fast: 10, mid: 50, slow: 150 }, lookbacks: { ...snapshot.lookbacks, momentum: 126, rsi: 9 } };
    const q = buildReviewPayload(input({ technical: technical(changed) })) as Record<string, Record<string, unknown>>;
    equal(Object.keys(q.technical_engine as object).filter((k) => /\d/.test(k)).sort(), [
      "average_daily_range_14d_pct",
      "excess_return_vs_market_126d_pct",
      "pct_from_52w_high",
      "return_126d_pct",
      "return_21d_pct",
      "rsi_9",
      "score_out_of_100",
      "sma_10d_usd",
      "sma_150d_usd",
      "sma_50d_usd",
      "volume_vs_prior_20d_avg",
    ]);
  });

  it("dates headlines on the New York calendar", () => {
    // 02:00 UTC on the 23rd is still the evening of the 22nd in New York.
    const p = buildReviewPayload(input()) as { recent_headlines: Array<{ date: string }> };
    equal(p.recent_headlines[0]?.date, "2026-09-22");
  });
});

describe("normalizeUrl", () => {
  it("ignores scheme, fragment and trailing slash but keeps the query", () => {
    equal(normalizeUrl("https://www.Reuters.com/markets/story/#top"), "www.reuters.com/markets/story");
    equal(normalizeUrl("http://www.reuters.com/markets/story"), "www.reuters.com/markets/story");
    equal(normalizeUrl("https://x.com/a?id=1"), "x.com/a?id=1");
    isNull(normalizeUrl("data"));
    isNull(normalizeUrl("javascript:alert(1)"));
  });
});

describe("groundSubmission", () => {
  const research: Research = {
    queries: ["HF Sinclair news"],
    pages: ["https://www.reuters.com/refiners-rally/", "https://www.wsj.com/diesel", "https://www.ft.com/margins", "https://www.ft.com/margins"],
  };

  const submission = parseSubmission({
    verdict: "supports_trade",
    conviction: 3,
    business_quality: "adequate",
    growth_outlook: "steady",
    valuation: "reasonable",
    catalysts: [
      { text: "Refiners rallied", source: "https://www.reuters.com/refiners-rally" },
      { text: "Margins widened", source: "https://www.ft.com/margins" },
      { text: "Earnings date set", source: "https://www.businesswire.com/news/dino" },
    ],
    risks: [
      { text: "Invented lawsuit", source: "https://www.bloomberg.com/never-seen" },
      { text: "Stretched valuation", source: "data" },
    ],
    upcoming_events: [{ text: "Q3 results", source: "not a url" }],
    thesis_breakers: ["Closes below the 50-day average"],
    summary: "Mostly supportive.",
  });

  it("marks each point by where its source really came from", () => {
    const g = groundSubmission(submission, research, input().headlines, 4);
    equal(g.catalysts.map((p) => p.check), ["search", "search", "headline"]);
    equal(g.risks.map((p) => p.check), ["unverified", "data"]);
    equal(g.upcomingEvents.map((p) => p.check), ["unverified"]);
    equal(g.unverifiedCount, 2);
    equal(g.pagesFound, 3);
    equal(g.searchQueries, ["HF Sinclair news"]);
    equal(g.thesisBreakers, ["Closes below the 50-day average"]);
  });

  it("verifies nothing when the review never searched", () => {
    const g = groundSubmission(submission, { queries: [], pages: [] }, [], 4);
    equal(g.catalysts.every((p) => p.check === "unverified"), true);
    equal(g.unverifiedCount, 5);
    equal(g.pagesFound, 0);
  });

  describe("the Strong label", () => {
    const clean = { ...submission, conviction: 4 as const, risks: [{ text: "Stretched valuation", source: "data" }], upcomingEvents: [] };

    it("goes to confident support whose every point checks out", () => {
      equal(groundSubmission(clean, research, input().headlines, 4).standout, true);
    });

    it("needs the configured conviction", () => {
      equal(groundSubmission({ ...clean, conviction: 3 }, research, input().headlines, 4).standout, false);
      equal(groundSubmission({ ...clean, conviction: 3 }, research, input().headlines, 3).standout, true);
    });

    it("is withheld when a single point cites a page the review never saw", () => {
      const one = { ...clean, risks: [...clean.risks, { text: "Invented lawsuit", source: "https://www.bloomberg.com/never-seen" }] };
      equal(groundSubmission(one, research, input().headlines, 4).standout, false);
    });

    it("needs a positive backed by a page it read, not just a headline or the numbers", () => {
      const headlineOnly = { ...clean, catalysts: [{ text: "Earnings date set", source: "https://www.businesswire.com/news/dino" }] };
      equal(groundSubmission(headlineOnly, research, input().headlines, 4).standout, false);
      const dataOnly = { ...clean, catalysts: [{ text: "Growth is fast", source: "data" }] };
      equal(groundSubmission(dataOnly, research, input().headlines, 4).standout, false);
    });

    it("never goes to a review that does not support the trade", () => {
      equal(groundSubmission({ ...clean, verdict: "neutral" }, research, input().headlines, 4).standout, false);
      equal(groundSubmission({ ...clean, verdict: "argues_against", conviction: 5 }, research, input().headlines, 4).standout, false);
    });
  });
});

describe("parseSubmission", () => {
  const valid = {
    verdict: "neutral",
    conviction: 2,
    business_quality: "strong",
    growth_outlook: "uncertain",
    valuation: "stretched",
    catalysts: [],
    risks: [],
    upcoming_events: [],
    thesis_breakers: [],
    summary: " Thin news. ",
  };

  it("accepts empty lists and trims text", () => {
    equal(parseSubmission(valid).summary, "Thin news.");
  });

  it("rejects a point without a source", () => {
    throwsMatching(() => parseSubmission({ ...valid, risks: [{ text: "Something" }] }), /risks\[0\] needs a text and a source/);
    throwsMatching(() => parseSubmission({ ...valid, verdict: "buy" }), /verdict/);
  });
});

describe("DeepAnalyst", () => {
  const answer = {
    verdict: "supports_trade", conviction: 4, business_quality: "strong", growth_outlook: "steady", valuation: "reasonable",
    catalysts: [{ text: "Refiners rallied", source: "https://www.reuters.com/refiners-rally" }],
    risks: [], upcoming_events: [], thesis_breakers: [], summary: "Supportive.",
  };

  it("asks once with the numbers and the search limit, and checks the sources of what comes back", async () => {
    const asked: AiRequest[] = [];
    const analyst = new DeepAnalyst({
      ai: "codex",
      model: "gpt-6.3-astra",
      effort: "medium",
      maxWebSearches: 2,
      standoutMinConviction: 4,
      ask: async (request) => {
        asked.push(request);
        return { output: answer, model: "claude-opus-5-6", queries: ["HF Sinclair news"], pages: ["https://www.reuters.com/refiners-rally/"], listPriceUsd: 0.2 };
      },
    });
    const review = await analyst.analyze(input());
    equal(asked.length, 1);
    equal([asked[0]?.model, asked[0]?.effort, asked[0]?.maxWebSearches, review.ai], ["gpt-6.3-astra", "medium", 2, "codex"]);
    equal(asked[0]?.prompt.includes('"max_web_searches": 2'), true);
    equal(asked[0]?.prompt.includes('"ticker": "DINO"'), true);
    equal(review.catalysts[0]?.check, "search");
    equal([review.standout, review.webSearches, review.pagesFound, review.model], [true, 1, 1, "claude-opus-5-6"]);
  });

  it("rejects an answer that does not fit the review", async () => {
    const analyst = new DeepAnalyst({ ai: "claude", model: "m", effort: "low", maxWebSearches: 1, standoutMinConviction: 4, ask: async () => ({ output: { ...answer, verdict: "buy" }, model: "m", queries: [], pages: [], listPriceUsd: 0 }) });
    await rejects(analyst.analyze(input()), /verdict/);
  });
});

describe("withPageChecks", () => {
  const point = (text: string, check: SourcedPoint["check"]): SourcedPoint => ({ text, source: check === "data" ? "data" : "https://example.com/story", check });
  const confirmed: PageCheck = { status: "confirmed", probability: 0.9, missingFigures: [] };
  const notConfirmed: PageCheck = { status: "not-confirmed", probability: 0.1, missingFigures: ["45"] };
  const unclear: PageCheck = { status: "unclear", probability: 0.5, missingFigures: [] };

  // Four points: two catalysts, one risk, one upcoming event.
  const review = (overrides: Partial<DeepAnalysis> = {}): DeepAnalysis => ({
    verdict: "supports_trade",
    conviction: 4,
    businessQuality: "strong",
    growthOutlook: "steady",
    valuation: "reasonable",
    catalysts: [point("Contract win", "search"), point("Earnings date set", "headline")],
    risks: [point("Stretched valuation", "data")],
    upcomingEvents: [point("Q3 results", "search")],
    thesisBreakers: [],
    summary: "Supportive.",
    standout: true,
    searchQueries: [],
    pagesFound: 3,
    unverifiedCount: 0,
    model: "claude-opus-5",
    costUsd: 0.1,
    webSearches: 1,
    analyzedAt: 1,
    ...overrides,
  });
  const none = [null, null, null, null];

  it("attaches each check to its point, in catalyst, risk, event order", () => {
    const r = withPageChecks(review(), [confirmed, null, null, unclear], 4);
    equal(r.catalysts[0]?.page, confirmed);
    equal(r.catalysts[1]?.page, undefined);
    equal(r.upcomingEvents[0]?.page, unclear);
    equal(r.unconfirmedCount, 0);
  });

  it("counts the points whose page does not state them", () => {
    const r = withPageChecks(review(), [notConfirmed, confirmed, null, notConfirmed], 4);
    equal(r.unconfirmedCount, 2);
    equal(r.catalysts[0]?.page?.missingFigures, ["45"]);
  });

  it("leaves data and unverified points as they are, even if handed a check for them", () => {
    const r = withPageChecks(
      review({ risks: [point("Stretched valuation", "data"), point("Remembered lawsuit", "unverified")], unverifiedCount: 1 }),
      [null, null, notConfirmed, notConfirmed, null],
      4,
    );
    equal(r.risks.map((p) => p.page), [undefined, undefined]);
    equal(r.unconfirmedCount, 0);
  });

  it("sets the count to zero when nothing was found wrong", () => {
    equal(withPageChecks(review(), none, 4).unconfirmedCount, 0);
  });

  it("keeps the Strong label when every checked page holds up", () => {
    equal(withPageChecks(review(), [confirmed, confirmed, null, unclear], 4).standout, true);
  });

  it("withholds the Strong label when a page does not state its point", () => {
    equal(withPageChecks(review(), [confirmed, notConfirmed, null, null], 4).standout, false);
    equal(withPageChecks(review(), [null, null, null, notConfirmed], 4).standout, false);
  });

  it("works the label out from the review's own facts, so a good page never gains one", () => {
    equal(withPageChecks(review({ standout: false }), none, 4).standout, true);
    equal(withPageChecks(review({ conviction: 3 }), none, 4).standout, false);
    equal(withPageChecks(review({ conviction: 3 }), none, 3).standout, true);
    equal(withPageChecks(review({ verdict: "neutral" }), none, 4).standout, false);
    equal(withPageChecks(review({ unverifiedCount: 1 }), none, 4).standout, false);
    equal(withPageChecks(review({ catalysts: [point("Earnings date set", "headline")] }), [null, null, null], 4).standout, false);
  });

  it("is the same when applied again, replacing the earlier checks", () => {
    const once = withPageChecks(review(), [notConfirmed, null, null, null], 4);
    equal(once.standout, false);
    const again = withPageChecks(once, [confirmed, null, null, null], 4);
    equal(again.catalysts[0]?.page, confirmed);
    equal(again.unconfirmedCount, 0);
    equal(again.standout, true);
  });

  it("changes nothing else about the review", () => {
    const before = review();
    const after = withPageChecks(before, [notConfirmed, null, null, null], 4);
    equal({ ...after, catalysts: before.catalysts, unconfirmedCount: undefined, standout: true }, { ...before, unconfirmedCount: undefined });
    equal(before.unconfirmedCount, undefined);
  });

  it("refuses a list of checks that does not fit the points", () => {
    throwsMatching(() => withPageChecks(review(), [confirmed], 4), /expected 4 checks, got 1/);
  });
});
