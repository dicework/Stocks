import { describe, it } from "node:test";

import { type AppConfig, DEFAULT_CONFIG } from "../config.ts";
import { closeTo, equal, isNull, lessThan, notNull } from "../core/testing.ts";
import type { BrokerSymbol } from "../data/mt5.ts";
import type { Fundamentals } from "../data/types.ts";
import type { DeepAnalysis, SourcedPoint } from "./deep-analysis.ts";
import { applyReviews, decide, type DecisionInput, type PortfolioState, withPosition } from "./decision.ts";
import type { FilterResult } from "./filters.ts";
import { type JevAssessment, type JevQuestionId, RED_FLAGS } from "./jev.ts";
import type { SetupType, TechnicalResult, TechnicalSnapshot } from "./technical.ts";

const NOW = Date.UTC(2026, 8, 22, 21, 0);
const DAY = 86_400_000;

function snapshot(overrides: Partial<TechnicalSnapshot> = {}): TechnicalSnapshot {
  return {
    symbol: "TEST",
    barIndex: 300,
    time: NOW - DAY,
    close: 100,
    smaFast: 98,
    smaMid: 94,
    smaSlow: 80,
    smaPeriods: { fast: 20, mid: 50, slow: 200 },
    lookbacks: { rsi: 14, atr: 14, relativeVolume: 20, momentum: 63, shortMomentum: 21, slope: 20 },
    smaMidSlopePct: 0.2,
    rsi: 60,
    atr: 2,
    atrPct: 2,
    relativeVolume: 1.8,
    avgDollarVolume: 500_000_000,
    pctFrom52wHigh: -1,
    macdHistogram: 0.5,
    relativeStrengthPct: 12,
    returnPct: 20,
    shortReturnPct: 6,
    overextensionAtr: 1,
    resistance: null,
    support: null,
    ...overrides,
  };
}

function technical(type: SetupType, score = 75, snap: Partial<TechnicalSnapshot> = {}): TechnicalResult {
  return {
    symbol: "TEST",
    snapshot: snapshot(snap),
    setup: { type, quality: 0.8, description: `a ${type} setup` },
    factors: [],
    score,
  };
}

function fundamentals(overrides: Partial<Fundamentals> = {}): Fundamentals {
  return {
    symbol: "TEST",
    providerSymbol: "NASDAQ:TEST",
    isin: null,
    name: "Test Corp",
    exchange: "NASDAQ",
    sector: null,
    industry: null,
    price: 100,
    marketCap: 5e9,
    avgVolume: 2e6,
    epsGrowthFwdPct: 40,
    salesGrowthFwdPct: 30,
    epsGrowthNext5YPct: null,
    salesGrowthNext5YPct: null,
    fiscalYearReported: "2025",
    epsGrowthTtmPct: null,
    salesGrowthTtmPct: null,
    grossMarginPct: null,
    operatingMarginPct: null,
    netMarginPct: null,
    returnOnEquityPct: null,
    debtToEquity: null,
    freeCashFlow: null,
    peRatio: null,
    forwardPeRatio: null,
    pegRatio: null,
    priceTarget: null,
    earningsDate: NOW + 60 * DAY,
    reference: null,
    asOf: NOW,
    ...overrides,
  };
}

const passing: FilterResult = { passed: true, gates: [], failures: [] };
const emptyPortfolio: PortfolioState = {
  equity: 10_000,
  currentHeatPct: 0,
  openPositions: 0,
  heldSymbols: new Set(),
  openNotional: 0,
  industryCounts: new Map(),
  sectorCounts: new Map(),
};

function input(overrides: Partial<DecisionInput> = {}): DecisionInput {
  return {
    fundamentals: fundamentals(),
    technical: technical("breakout"),
    filters: passing,
    jev: null,
    regime: "healthy",
    portfolio: emptyPortfolio,
    now: NOW,
    ...overrides,
  };
}

/** A news check that found `detected` in the headlines. */
function jev(detected: JevQuestionId[], flagged = detected.some((d) => RED_FLAGS.includes(d))): JevAssessment {
  return {
    model: "jev-test",
    headlineCount: 5,
    articlesRead: 5,
    probabilities: Object.fromEntries(detected.map((d) => [d, 0.9])),
    detected,
    flagged,
    evidence: {},
    inputTokens: 500,
  };
}

const found = (text: string): SourcedPoint => ({ text, source: "https://example.com/story", check: "search" });

function deep(verdict: DeepAnalysis["verdict"], overrides: Partial<DeepAnalysis> = {}): DeepAnalysis {
  return {
    verdict,
    conviction: 4,
    businessQuality: "strong",
    growthOutlook: "steady",
    valuation: "reasonable",
    catalysts: [found("Contract win")],
    risks: [found("Guidance was cut last week")],
    thesisBreakers: [],
    upcomingEvents: [],
    summary: "Guidance was cut last week.",
    standout: false,
    searchQueries: ["TEST news"],
    pagesFound: 4,
    unverifiedCount: 0,
    model: "claude-opus-5",
    costUsd: 0.1,
    webSearches: 2,
    analyzedAt: NOW,
    ...overrides,
  };
}

const config: AppConfig = DEFAULT_CONFIG;

/** A news check with these answers; an answer is Yes from the flag threshold. */
function jevAnswering(probabilities: Partial<Record<JevQuestionId, number>>, evidence: JevAssessment["evidence"] = {}): JevAssessment {
  const detected = (Object.keys(probabilities) as JevQuestionId[]).filter((id) => (probabilities[id] ?? 0) >= config.funnel.jevFlagProbability);
  return { ...jev(detected), probabilities, evidence };
}

describe("decide: avoid", () => {
  it("names the failed hard filter", () => {
    const d = decide(input({ filters: { passed: false, gates: [], failures: ["Sales expected to grow this year"] } }), config);
    equal(d.status, "avoid");
    equal(d.reasons[0], "Fails: sales expected to grow this year");
    equal(d.plan, null);
  });

  it("rejects a stock with no recognisable setup", () => {
    equal(decide(input({ technical: technical("none") }), config).status, "avoid");
  });

  it("rejects a score below the minimum", () => {
    const d = decide(input({ technical: technical("breakout", config.funnel.minTechnicalScore - 1) }), config);
    equal(d.status, "avoid");
  });

});

describe("applyReviews", () => {
  const ready = decide(input(), config);
  const withReview = (scanned: typeof ready, review: DeepAnalysis, symbol: string) => applyReviews(scanned, [{ review, earlier: false }], symbol);

  describe("from both AIs", () => {
    const both = (claude: DeepAnalysis["verdict"], codex: DeepAnalysis["verdict"], earlier = false) =>
      applyReviews(ready, [{ review: deep(claude), earlier }, { review: deep(codex, { ai: "codex" }), earlier: false }], "TEST");

    it("takes a buy off the list when either argues against it, and still says what the other one found", () => {
      const d = both("supports_trade", "argues_against");
      equal([d.status, d.plan, d.headline], ["avoid", null, "Skip TEST: Codex's review argues against it"]);
      equal(d.reasons[0]?.startsWith("Codex's news and business review argues against it"), true);
      equal(d.reasons.some((r) => r.startsWith("Claude's news and business review supports it")), true);
      equal(both("argues_against", "neutral").headline, "Skip TEST: Claude's review argues against it");
    });

    it("names both when both argue against it", () => {
      const d = both("argues_against", "argues_against", true);
      equal(d.headline, "Skip TEST: Claude's and Codex's reviews argue against it");
      equal(d.reasons.slice(0, 2).map((r) => r.split(" argues")[0]), ["An earlier Claude review", "Codex's news and business review"]);
      // The scan's own reasons are repeated once, not once per review.
      equal(d.reasons.length, 2 + ready.reasons.length);
    });

    it("adds both as reasons when both support it, without changing the plan", () => {
      const d = both("supports_trade", "supports_trade");
      equal([d.status, d.plan, d.reasons.length], ["ready", ready.plan, ready.reasons.length + 2]);
    });
  });

  it("takes a buy off the list when the review argues against it", () => {
    const d = withReview(ready, deep("argues_against"), "TEST");
    equal(ready.status, "ready");
    equal(d.status, "avoid");
    equal(d.plan, null);
    equal(d.reasons[0]?.includes("Guidance was cut"), true);
  });

  it("adds support to a buy without changing the plan", () => {
    const d = withReview(ready, deep("supports_trade"), "TEST");
    equal(d.status, "ready");
    equal(d.plan, ready.plan);
    equal(d.reasons.length, ready.reasons.length + 1);
  });

  it("treats a neutral review as a warning only", () => {
    const d = withReview(ready, deep("neutral"), "TEST");
    equal(d.status, "ready");
    equal(d.reasons, ready.reasons);
    equal(d.warnings.some((w) => w.startsWith("Claude's review is neutral")), true);
  });

  it("can move a watch-list stock to avoid, but never promotes one", () => {
    const watching = decide(input({ technical: technical("continuation") }), config);
    equal(withReview(watching, deep("argues_against"), "TEST").status, "avoid");
    equal(withReview(watching, deep("supports_trade"), "TEST").status, "watch");
  });

  it("replaces rather than stacks when run again", () => {
    const once = withReview(ready, deep("supports_trade"), "TEST");
    const again = withReview(ready, deep("supports_trade"), "TEST");
    equal(again, once);
  });

  it("surfaces upcoming events and extreme valuation", () => {
    const review = deep("neutral", { upcomingEvents: [{ text: "Q3 earnings on 2026-10-28", source: "data", check: "data" }], valuation: "extreme" });
    const d = withReview(ready, review, "TEST");
    equal(d.warnings.includes("Upcoming: Q3 earnings on 2026-10-28"), true);
    equal(d.warnings.some((w) => w.startsWith("Valuation is extreme")), true);
  });

  it("warns about points whose source the review never saw", () => {
    const d = withReview(ready, deep("neutral", { unverifiedCount: 2 }), "TEST");
    equal(d.warnings.some((w) => w.startsWith("2 of Claude's points cite a page")), true);
    equal(withReview(ready, deep("neutral"), "TEST").warnings.some((w) => w.includes("never returned")), false);
  });

  it("does not count support as a reason unless it rests on news the review found", () => {
    const unbacked = deep("supports_trade", {
      catalysts: [{ text: "Strong growth", source: "data", check: "data" }],
      risks: [{ text: "A remembered lawsuit", source: "https://example.com/old", check: "unverified" }],
      unverifiedCount: 1,
    });
    const d = withReview(ready, unbacked, "TEST");
    equal(d.status, "ready");
    equal(d.reasons, ready.reasons);
    equal(d.warnings.some((w) => w.startsWith("Claude leans towards it but found no news source")), true);
  });

  describe("pages found not to state their point", () => {
    const wrongPage: SourcedPoint["page"] = { status: "not-confirmed", probability: 0.1, missingFigures: ["45"] };
    const rightPage: SourcedPoint["page"] = { status: "confirmed", probability: 0.9, missingFigures: [] };
    const warning = (d: ReturnType<typeof applyReviews>): string | undefined => d.warnings.find((w) => w.includes("not stated on the page"));

    it("warns, counting the points and naming the checks", () => {
      const d = withReview(ready, deep("neutral", { unconfirmedCount: 2 }), "TEST");
      equal(
        warning(d),
        "2 of Claude's points are not stated on the page they cite (checked by Jev and by matching figures); check them before relying on them",
      );
    });

    it("says nothing for a review checked clean or never checked", () => {
      equal(warning(withReview(ready, deep("neutral", { unconfirmedCount: 0 }), "TEST")), undefined);
      equal(warning(withReview(ready, deep("neutral"), "TEST")), undefined);
    });

    it("stops counting a point as news backing, so support that rests on it is only a note", () => {
      const unconfirmed = deep("supports_trade", {
        catalysts: [{ ...found("Contract win"), page: wrongPage }],
        risks: [],
        unconfirmedCount: 1,
      });
      const d = withReview(ready, unconfirmed, "TEST");
      equal(d.status, "ready");
      equal(d.reasons, ready.reasons);
      equal(d.warnings.some((w) => w.startsWith("Claude leans towards it but found no news source")), true);
      equal(warning(d) !== undefined, true);
    });

    it("still counts a point whose page held up", () => {
      const mixed = deep("supports_trade", {
        catalysts: [{ ...found("Contract win"), page: wrongPage }, { ...found("Guidance raised"), page: rightPage }],
        risks: [],
        unconfirmedCount: 1,
      });
      const d = withReview(ready, mixed, "TEST");
      equal(d.reasons.length, ready.reasons.length + 1);
      equal(warning(d) !== undefined, true);
    });

    it("counts a point whose page was only unclear, unreadable or unchecked", () => {
      for (const status of ["unclear", "unreadable", "unchecked"] as const) {
        const d = withReview(ready, deep("supports_trade", { catalysts: [{ ...found("Contract win"), page: { status, probability: null, missingFigures: [] } }], risks: [] }), "TEST");
        equal(d.reasons.length, ready.reasons.length + 1, status);
      }
    });

    it("never upgrades a status or touches the plan, whatever the pages say", () => {
      const watching = decide(input({ technical: technical("continuation") }), config);
      for (const page of [wrongPage, rightPage]) {
        for (const verdict of ["supports_trade", "neutral"] as const) {
          const review = deep(verdict, { catalysts: [{ ...found("Contract win"), page }], unconfirmedCount: page === wrongPage ? 1 : 0 });
          equal(withReview(watching, review, "TEST").status, "watch");
          const onReady = withReview(ready, review, "TEST");
          equal(onReady.status, "ready");
          equal(onReady.plan, ready.plan);
        }
      }
    });

    it("leaves an argues-against review taking the stock off the list, with the warning attached", () => {
      const d = withReview(ready, deep("argues_against", { unconfirmedCount: 1 }), "TEST");
      equal(d.status, "avoid");
      equal(warning(d) !== undefined, true);
    });
  });
});

describe("decide: watch", () => {
  it("waits on an overextended stock", () => {
    const d = decide(input({ technical: technical("breakout", 80, { overextensionAtr: 3.5 }) }), config);
    equal(d.status, "watch");
    equal(d.reasons[0]?.startsWith("Stretched"), true);
  });

  it("waits on a trend with no entry trigger", () => {
    equal(decide(input({ technical: technical("continuation") }), config).status, "watch");
  });

  it("waits when resistance leaves too little reward", () => {
    // Pullback with the prior high only 2% overhead: target is capped well under 2R.
    const d = decide(input({ technical: technical("pullback", 75, { resistance: 102 }) }), config);
    equal(d.status, "watch");
    lessThan(notNull(d.plan).rewardToRisk1, config.risk.minRewardToRisk);
  });

  it("waits when the position limit is reached", () => {
    const d = decide(input({ portfolio: { ...emptyPortfolio, openPositions: config.risk.maxOpenPositions } }), config);
    equal(d.status, "watch");
  });

  it("holds back a second name from an industry already held", () => {
    const f = fundamentals({ industry: "Oil Refining/Marketing", sector: "Energy Minerals" });
    const held = { ...emptyPortfolio, industryCounts: new Map([["Oil Refining/Marketing", 1]]) };
    const d = decide(input({ fundamentals: f, portfolio: held }), config);
    equal(d.status, "watch");
    equal(d.reasons[0]?.includes("Oil Refining/Marketing"), true);
  });

  it("holds back a name once its sector is at the limit", () => {
    const f = fundamentals({ industry: "Semiconductors", sector: "Electronic Technology" });
    const held = { ...emptyPortfolio, sectorCounts: new Map([["Electronic Technology", config.risk.maxPositionsPerSector]]) };
    equal(decide(input({ fundamentals: f, portfolio: held }), config).status, "watch");
  });

  it("does not double up on a held symbol", () => {
    const d = decide(input({ portfolio: { ...emptyPortfolio, heldSymbols: new Set(["TEST"]) } }), config);
    equal(d.status, "watch");
  });

  it("lets a Jev news flag hold a candidate back only when it is allowed to affect decisions", () => {
    const shadow = decide(input({ jev: jev(["takeoverAgreed"]) }), config);
    equal(shadow.status, "ready");
    equal(shadow.warnings.some((w) => w.includes("agreed takeover") && w.includes("shadow mode")), true);

    const live = decide(input({ jev: jev(["takeoverAgreed"]) }), { ...config, funnel: { ...config.funnel, jevAffectsRanking: true } });
    equal(live.status, "watch");
    equal(live.reasons[0]?.startsWith("Recent news reports an agreed takeover"), true);
  });

  it("fails closed: once Jev may affect decisions, a stock whose news it did not check waits", () => {
    const live = { ...config, funnel: { ...config.funnel, jevAffectsRanking: true } };
    const unchecked = decide(input({ jev: null }), live);
    equal(unchecked.status, "watch");
    equal(unchecked.reasons[0], "Jev has not checked its news; read it before buying");
    equal(decide(input({ jev: jev([]) }), live).status, "ready");
    equal(decide(input({ jev: null }), config).status, "ready");
  });

  it("treats a downgrade or good news as context, never as a reason to wait", () => {
    const live = { ...config, funnel: { ...config.funnel, jevAffectsRanking: true } };
    const downgraded = decide(input({ jev: jev(["downgrade"]) }), live);
    equal(downgraded.status, "ready");
    equal(downgraded.warnings.some((w) => w.includes("analyst downgrade")), true);
    const good = decide(input({ jev: jev(["beatOrRaise"]) }), live);
    equal(good.status, "ready");
    equal(good.warnings.some((w) => w.startsWith("News check")), false);
  });
});

describe("decide: a setback at the company itself", () => {
  const live = { ...config, funnel: { ...config.funnel, jevAffectsRanking: true } };
  const setback = jev(["companySetback"]);

  it("is listed as a warning, whether or not Jev may decide", () => {
    const text = "News check: recent news appears to report a setback at the company itself, such as a lost customer, a departing chief executive or a failed product (Jev 90% sure)";
    equal(decide(input({ jev: setback }), live).warnings.includes(text), true);
    equal(decide(input({ jev: setback }), config).warnings.includes(`${text} (shadow mode: shown, not used to decide)`), true);
  });

  it("never changes the status, even once Jev decides", () => {
    for (const cfg of [config, live]) {
      equal(decide(input({ jev: setback }), cfg).status, "ready");
      equal(decide(input({ jev: setback, technical: technical("continuation") }), cfg).status, "watch");
    }
    equal(decide(input({ jev: setback }), live).plan, decide(input({ jev: jev([]) }), live).plan);
  });
});

describe("decide: when a news check is worth asking for", () => {
  const live = { ...config, funnel: { ...config.funnel, jevAffectsRanking: true } };
  const titleOnly = jevAnswering({ shareSale: 0.9 });
  const confirmed = jevAnswering({ shareSale: 0.9 }, { shareSale: [{ title: "Prices $500M offering", url: null, published: 1, probability: 0.95 }] });
  const heldBack = "Kept off Buy by a warning read from a headline alone; no full article confirmed it. An AI check can tell whether it is real.";

  it("suggests it on a buy whose red flag Jev was unsure about", () => {
    const d = decide(input({ jev: jevAnswering({ shareSale: 0.45 }) }), live);
    equal(d.status, "ready");
    equal(d.aiCheck, "Jev is unsure whether the news reports a share sale (45% sure); an AI check can settle it");
    equal(decide(input({ jev: jevAnswering({ shareSale: 0.45 }) }), config).aiCheck, d.aiCheck);
  });

  it("starts at the unsure threshold and ends at the flag threshold", () => {
    const ask = (p: number) => decide(input({ jev: jevAnswering({ shareSale: p }) }), live);
    isNull(ask(0.29).aiCheck);
    equal(ask(0.3).aiCheck?.includes("(30% sure)"), true);
    equal(ask(0.69).aiCheck?.includes("(69% sure)"), true);
    equal(ask(0.7).status, "watch");
    isNull(decide(input({ jev: jevAnswering({ shareSale: 0.7 }) }), config).aiCheck);
  });

  it("names the red flag Jev was most unsure about, not the other questions", () => {
    const d = decide(input({ jev: jevAnswering({ shareSale: 0.35, takeoverAgreed: 0.5, downgrade: 0.6, companySetback: 0.65 }) }), live);
    equal(d.aiCheck, "Jev is unsure whether the news reports an agreed takeover (50% sure); an AI check can settle it");
    isNull(decide(input({ jev: jevAnswering({ downgrade: 0.5, beatOrRaise: 0.5, companySetback: 0.5 }) }), live).aiCheck);
  });

  it("says nothing when Jev saw nothing, read nothing or was not run", () => {
    isNull(decide(input({ jev: jevAnswering({ shareSale: 0.1, takeoverAgreed: 0.05 }) }), live).aiCheck);
    isNull(decide(input({ jev: { ...jevAnswering({ shareSale: 0.5 }), headlineCount: 0 } }), live).aiCheck);
    isNull(decide(input({ jev: null }), config).aiCheck);
  });

  it("suggests it on a stock Jev held back from Buy by a headline alone", () => {
    const d = decide(input({ jev: titleOnly }), live);
    equal(d.status, "watch");
    equal(d.aiCheck, heldBack);
    equal(d.reasons[0]?.startsWith("Recent news reports a share sale"), true);
  });

  it("does not when an article confirmed the flag, or confirmed one of several", () => {
    const d = decide(input({ jev: confirmed }), live);
    equal(d.status, "watch");
    isNull(d.aiCheck);
    const two = jevAnswering({ shareSale: 0.9, takeoverAgreed: 0.9 }, confirmed.evidence);
    equal(decide(input({ jev: two }), live).status, "watch");
    isNull(decide(input({ jev: two }), live).aiCheck);
  });

  it("does not for the other reasons a stock waits, nor for one Jev has not checked", () => {
    isNull(decide(input({ jev: jevAnswering({ shareSale: 0.5 }), technical: technical("continuation") }), live).aiCheck);
    const unchecked = decide(input({ jev: null }), live);
    equal(unchecked.status, "watch");
    isNull(unchecked.aiCheck);
  });

  it("does not for a stock that is skipped", () => {
    const failed = { passed: false, gates: [], failures: ["Sales expected to grow this year"] };
    const d = decide(input({ filters: failed, jev: titleOnly }), live);
    equal(d.status, "avoid");
    isNull(d.aiCheck);
    isNull(decide(input({ technical: technical("none"), jev: jevAnswering({ shareSale: 0.5 }) }), live).aiCheck);
  });
});

describe("decide: sizing against a connected broker", () => {
  // Entry 100, stop 96, limit 101: $5 at risk per share, so a 1% budget on $10,000 is 20 shares.
  const fourX: AppConfig = { ...config, risk: { ...config.risk, leverage: 4, riskPerTradePct: 1, maxPositionPct: 20 } };
  const listed = (marginPct: number | null): BrokerSymbol => ({
    name: "TEST.CFD",
    isin: null,
    description: "Test",
    path: "Stocks",
    currency: "USD",
    contractSize: 1,
    volumeMin: 0.1,
    volumeStep: 0.1,
    financingPctPerYear: 6,
    marginPct,
  });
  const plan = (overrides: Partial<DecisionInput>) => notNull(decide(input(overrides), fourX).plan);

  it("uses your own leverage when the broker allows more", () => {
    const withoutBroker = plan({});
    const atFivePct = plan({ broker: listed(5) });
    equal([withoutBroker.shares, withoutBroker.sizingConstraint], [20, "risk"]);
    equal([atFivePct.shares, atFivePct.sizingConstraint], [20, "risk"]);
    // 20 shares at the 101 limit, 5% of it held as margin.
    closeTo(atFivePct.marginUsd, 20 * 101 * 0.05, 9);
    equal(withoutBroker.marginUsd, 0);
  });

  it("never uses more leverage than the broker allows on the share", () => {
    // Full margin means no leverage: 20% of $10,000 at the $101 limit is 19.8, so 19 shares.
    equal([plan({ broker: listed(100) }).shares, plan({ broker: listed(100) }).sizingConstraint], [19, "position"]);
  });

  it("counts a share whose margin MT5 cannot state as needing full margin", () => {
    equal(plan({ broker: listed(null) }).shares, 19);
  });

  it("never plans more margin than the account has free", () => {
    // $400 free at 20% margin supports $2,000 of shares: 19 at $101.
    const tight = { ...emptyPortfolio, freeMarginUsd: 400 };
    const p = plan({ broker: listed(20), portfolio: tight });
    equal([p.shares, p.sizingConstraint], [19, "buying-power"]);
    lessThan(p.marginUsd, 400 + 1e-9);
  });

  it("uses up free margin as the scan adds positions", () => {
    const after = withPosition({ ...emptyPortfolio, freeMarginUsd: 400 }, { symbol: "A", riskPct: 1, notional: 1000, industry: null, sector: null, marginUsd: 150 });
    equal(after.freeMarginUsd, 250);
    equal("freeMarginUsd" in withPosition(emptyPortfolio, { symbol: "A", riskPct: 1, notional: 1000, industry: null, sector: null }), false);
  });
});

describe("decide: ready", () => {
  it("produces a plan whose numbers follow from the rules", () => {
    const d = decide(input(), config);
    equal(d.status, "ready");
    const plan = notNull(d.plan);

    // Entry is the last close; ATR 2 with a 2x multiple puts the stop at 96.
    closeTo(plan.entry, 100, 12);
    closeTo(plan.stop, 96, 12);
    equal(plan.stopBasis, "atr");
    closeTo(plan.maxEntry, 101, 12);

    // Targets at 2R and 3.5R of a 4-point risk.
    closeTo(plan.target1, 108, 12);
    closeTo(plan.target2, 114, 12);
    closeTo(plan.rewardToRisk1, 2, 12);

    // Sized at the 101 maximum fill: 1% of 10,000 is 100 over 5 per share = 20 shares,
    // but the 20% position cap (2,000 / 101 = 19.8) binds first.
    equal(plan.shares, 19);
    equal(plan.sizingConstraint, "position");
    closeTo(plan.riskAmount, 19 * 5, 12);
    equal(d.headline.startsWith("Buy 19 TEST near $100.00"), true);
  });

  it("keeps risk within budget for any fill up to the maximum entry", () => {
    const plan = notNull(decide(input({ technical: technical("breakout", 75, { atr: 5, atrPct: 5 }) }), config).plan);
    const worstCaseRisk = plan.shares * (plan.maxEntry - plan.stop);
    lessThan(worstCaseRisk, config.risk.equity * (config.risk.riskPerTradePct / 100) + 1e-9);
  });

  it("uses leverage for bigger positions without raising the risk", () => {
    const margin: AppConfig = { ...config, risk: { ...config.risk, leverage: 2 } };
    const cash = notNull(decide(input(), config).plan);
    const levered = notNull(decide(input(), margin).plan);
    // The 20% position cap bound at 19 shares; at 2x the 1% risk rule binds at 20.
    equal(cash.shares, 19);
    equal(levered.shares, 20);
    equal(levered.sizingConstraint, "risk");
    lessThan(levered.riskAmount, config.risk.equity * 0.01 + 1e-9);
  });

  it("stops at the buying power already used by open positions", () => {
    const busy = { ...emptyPortfolio, openNotional: 9_000 };
    const plan = notNull(decide(input({ portfolio: busy }), config).plan);
    // 10,000 of buying power minus 9,000 in use leaves 1,000: 9 shares at the 101 limit.
    equal(plan.shares, 9);
    equal(plan.sizingConstraint, "buying-power");
  });

  it("halves risk in a defensive market", () => {
    // Widen the stop so the risk rule, not the position cap, is the binding constraint.
    const wide = technical("breakout", 75, { atr: 5, atrPct: 5 });
    const healthy = notNull(decide(input({ technical: wide }), config).plan);
    const defensive = notNull(decide(input({ technical: wide, regime: "defensive" }), config).plan);
    equal(healthy.sizingConstraint, "risk");
    // Stop 90, max entry 102.5: 1% = 100 over 12.5 per share = 8 shares; halved = 4.
    equal(healthy.shares, 8);
    equal(defensive.shares, 4);
  });

  it("flags earnings inside the holding window without rejecting", () => {
    const d = decide(input({ fundamentals: fundamentals({ earningsDate: NOW + 12 * DAY }) }), config);
    equal(d.status, "ready");
    equal(d.warnings.some((w) => w.startsWith("Earnings in 12 days")), true);
  });

  it("ranks by the technical score alone", () => {
    const d = decide(input({ jev: jev([]) }), { ...config, funnel: { ...config.funnel, jevAffectsRanking: true } });
    closeTo(d.rankScore, 75, 12);
  });
});
