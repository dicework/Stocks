import { describe, it } from "node:test";

import { type AppConfig, DEFAULT_CONFIG } from "../config.ts";
import type { Bar } from "../core/indicators.ts";
import { closeTo, equal } from "../core/testing.ts";
import type { CompanyFacts } from "../data/types.ts";
import type { CompanyReview, SavedCompanyReview } from "../engine/trend-review.ts";
import { daily, facts, price, SESSION_ZERO } from "../engine/trend-testing.ts";
import { confirmBuy, emptyPortfolio, type Portfolio } from "../portfolio/portfolio.ts";
import { accountRoom, type CompanyView, emptyTrendLog, evaluateTrends, matchesHistory, reviewsToFollowUp, runTrendScan, stopHitOn, trendPlan, type TrendScan, type TrendView, updateTrendLog, weeklyPayload, whyAskAgain } from "./trends.ts";

const T = DEFAULT_CONFIG.trends;
const DAY = 86_400_000;
const NOW = SESSION_ZERO + DAY / 2;
const MEMORY = ["MU", "SNDK", "WDC", "STX", "NTAP"];

/** Five memory companies in a growing theme; MU by default is a Buy. */
function scan(over: { companies?: Partial<Record<string, Partial<CompanyFacts>>>; regime?: "healthy" | "defensive" } = {}): TrendScan {
  return {
    version: 1,
    asOfDate: "2026-06-01",
    generatedAt: NOW,
    market: { symbol: "AMEX:SPY", close: 110, sma: 100, smaPeriod: 200, pctFromSma: 10, regime: over.regime ?? "healthy" },
    companies: MEMORY.map((symbol) => ({
      theme: "memory",
      facts: facts({ symbol, ...(symbol === "MU" ? {} : { grossMarginPct: 5, operatingMarginPct: -50, freeCashFlowTtm: -900_000_000, salesGrowthPriorQuarterPct: 90 }), ...over.companies?.[symbol] }),
      price: price({ excessLongPct: symbol === "MU" ? 30 : 5 }),
    })),
    stopHits: {},
    splitSuspects: [],
    problems: [],
  };
}

const review = (over: Partial<CompanyReview> = {}, at: number = NOW): SavedCompanyReview => ({
  symbol: "MU",
  review: {
    verdict: "neutral", outlook: "steady", positives: [], risks: [], upcoming: [], seriousProblems: [], insiders: "not_found", insiderNote: null,
    inShort: null, breakers: [], breakerChecks: [], summary: "", searchQueries: [], pagesFound: 0, unverifiedCount: 0, model: "m", analyzedAt: at, ...over,
  },
});

const empty = emptyPortfolio(T.equity);
const holding = (stop = 90): Portfolio =>
  confirmBuy(empty, { symbol: "MU", providerSymbol: "NASDAQ:MU", industry: null, sector: null, shares: 5, entryPrice: 100, entryDate: "2026-05-28", stop, target: null });
const evaluate = (s: TrendScan = scan(), saved: SavedCompanyReview[] = [], portfolio: Portfolio = empty, now = NOW, config: AppConfig = DEFAULT_CONFIG): TrendView =>
  evaluateTrends(s, saved, portfolio, config, now);
const mu = (view: TrendView): CompanyView => view.companies.find((c) => c.symbol === "MU") as CompanyView;

describe("whyAskAgain", () => {
  const { review: saved } = review({}, NOW - 10 * DAY);
  const reported = (days: number): CompanyFacts => facts({ lastEarningsDate: NOW + days * DAY });

  it("asks after new results, and when the review is too old to count", () => {
    equal(whyAskAgain(saved, true, reported(-20), true, NOW), null);
    equal(/new results came out on/.test(whyAskAgain(saved, true, reported(-2), true, NOW) ?? ""), true);
    // A date in the future is a plan, not a report.
    equal(whyAskAgain(saved, true, reported(2), true, NOW), null);
    equal(/too old to count/.test(whyAskAgain(saved, false, reported(-20), false, NOW) ?? ""), true);
  });

  it("asks for a first look only at a company the owner holds", () => {
    equal([whyAskAgain(null, false, facts(), false, NOW), whyAskAgain(null, false, facts(), true, NOW)], [null, "its news has not been checked yet"]);
  });

  it("sells a held company, and stops the Buy, when a proven point came true", () => {
    const met = review({ breakerChecks: [{ text: "The main customer leaves", status: "happened", note: { text: "It left", source: "https://x.example", check: "search" } }] });
    equal(mu(evaluate(scan(), [met], holding())).label, "sell");
    equal([mu(evaluate(scan(), [met])).signal.buy, mu(evaluate(scan(), [met])).signal.exits.length], [false, 1]);
  });
});

describe("evaluateTrends", () => {
  it("labels, sizes and orders the companies", () => {
    const view = evaluate();
    equal(view.themes.find((t) => t.id === "memory")?.stage, "growing");
    equal(view.themes.find((t) => t.id === "robotics")?.stage, "unknown");
    equal([view.companies[0]?.symbol, view.companies[0]?.label], ["MU", "buy"]);
    equal(view.companies[1]?.label, "pass");
    // Strength is measured against the theme's median of 5.
    equal(mu(view).score.parts.find((p) => p.id === "strength")?.points, 15);
  });

  it("switches to Hold or Sell once the owner holds it, while the paper record still sees a Buy", () => {
    const held = mu(evaluate(scan(), [], holding()));
    equal([held.label, held.owned, held.signal.buy, held.plan], ["hold", true, true, null]);
    const hit = scan();
    const position = holding();
    hit.stopHits[position.positions[0]?.id ?? ""] = "2026-05-29";
    const sold = mu(evaluate(hit, [], position));
    equal([sold.label, sold.signal.exits], ["sell", []]);
  });

  it("does not sell on a stop from before a stock split", () => {
    const s = scan();
    const position = { ...holding(), positions: holding().positions.map((p) => ({ ...p, stop: 900 })) };
    equal(mu(evaluate(s, [], position)).label, "sell");
    s.splitSuspects.push(position.positions[0]?.id ?? "");
    equal(mu(evaluate(s, [], position)).label, "hold");
  });

  it("lets a review count for its time and no longer, the newest first", () => {
    const bad = review({ verdict: "argues_against" });
    equal(mu(evaluate(scan(), [bad])).label, "wait");
    const later = mu(evaluate(scan(), [bad], empty, NOW + 31 * DAY));
    equal([later.label, later.reviewCounts, later.reviews.length], ["buy", false, 1]);
    equal(mu(evaluate(scan(), [bad, review({ insiders: "net_buying" }, NOW + 1)], empty, NOW + 2)).score.total, 100);
  });

  it("puts the newest review of each AI together, and a warning from either one holds back a Buy", () => {
    const calm = review({ insiders: "net_buying" }, NOW - DAY);
    const codex = (over: Partial<CompanyReview>, at = NOW): SavedCompanyReview => review({ ai: "codex", ...over }, at);
    const agreed = mu(evaluate(scan(), [calm, codex({ insiders: "net_buying" })]));
    equal([agreed.label, agreed.score.total, agreed.reviews.map((r) => r.review.ai ?? "claude")], ["buy", 100, ["claude", "codex"]]);
    const objected = mu(evaluate(scan(), [calm, codex({ verdict: "argues_against" })]));
    equal([objected.label, objected.reasons], ["wait", ["Codex's review argues against it"]]);
    // An old objection stops counting on its own, while the other AI's newer review goes on.
    equal(mu(evaluate(scan(), [review({}, NOW + 20 * DAY), codex({ verdict: "argues_against" })], empty, NOW + 31 * DAY)).label, "buy");
  });

  it("has the next review follow up the points that still count, or else the last ones", () => {
    const reviews = (claudeCounts: boolean, codexCounts: boolean) => [
      { review: review({ summary: "claude" }, 1).review, counts: claudeCounts },
      { review: review({ ai: "codex", summary: "codex" }, 2).review, counts: codexCounts },
    ];
    const who = (list: ReturnType<typeof reviews>) => reviewsToFollowUp(list).map((r) => r.summary);
    equal([who(reviews(true, true)), who(reviews(true, false)), who(reviews(false, false)), who([])], [["claude", "codex"], ["claude"], ["codex"], []]);
  });

  it("does not promise that a review can make up for missing figures", () => {
    // The 25 growth points are unknown. Only the score is missing, but the best review adds 15 and leaves it under 70.
    const c = mu(evaluate(scan({ companies: { MU: { salesGrowthQuarterPct: null, salesGrowthPriorQuarterPct: null, shareCountGrowthPct: 10, operatingMarginPct: 0 } } })));
    equal(c.conditions.filter((x) => !x.passed).length, 1);
    equal([c.label, c.score.aiCanAdd, c.score.unchecked], ["wait", 15, 40]);
    equal([c.score.total + c.score.unchecked >= T.buyScore, c.score.total + c.score.aiCanAdd >= T.buyScore, c.worthAsking], [true, false, false]);
  });

  it("points out a company that only lacks what a review could check", () => {
    // Three quarters of the growth points gone: 85 becomes 66.
    const s = scan({ companies: { MU: { salesGrowthQuarterPct: 30, salesGrowthPriorQuarterPct: 45 } } });
    const c = mu(evaluate(s));
    equal([c.label, c.worthAsking, c.score.total + c.score.aiCanAdd >= T.buyScore], ["wait", true, true]);
    equal(mu(evaluate(s, [review()])).worthAsking, false);
    equal(mu(evaluate(scan({ companies: { MU: { ...s.companies[0]?.facts, earningsDate: null } } }))).worthAsking, false);
  });
});

describe("trendPlan", () => {
  it("sizes at the highest price to pay, by the risk to the stop, and halves in a weak market", () => {
    // Stop 4 x ATR of 2 below 110 = 102; the most to pay is 111; $100 of risk / 9 = 11 shares, but 10% of $10,000 buys 9.
    const p = trendPlan(price(), accountRoom(empty), 1, T);
    equal([p?.stop, p?.maxEntry, p?.shares, p?.limitedBy], [102, 111, 9, "position"]);
    // $50 of risk / 9 = 5.
    equal([trendPlan(price(), accountRoom(empty), 0.5, T)?.shares, trendPlan(price(), accountRoom(empty), 0.5, T)?.limitedBy], [5, "risk"]);
    closeTo(trendPlan(price(), accountRoom(empty), 0.5, T)?.riskAmount ?? 0, 45, 9);
    equal(trendPlan(price({ atr: null }), accountRoom(empty), 1, T), null);
  });

  it("keeps the stop between 5% and 25% away", () => {
    closeTo(trendPlan(price({ atr: 0.1 }), accountRoom(empty), 1, T)?.stop ?? 0, 104.5, 9);
    closeTo(trendPlan(price({ atr: 20 }), accountRoom(empty), 1, T)?.stop ?? 0, 82.5, 9);
  });
});

describe("stopHitOn and matchesHistory", () => {
  const position = { entryDate: "2026-06-02", entryPrice: 100, stop: 95 };
  it("counts the low after the day of purchase, and only the close on that day", () => {
    const bars = daily([100, 100, 100, 100], SESSION_ZERO, { 0: { low: 90 }, 1: { low: 94 }, 3: { low: 95 } });
    equal(stopHitOn(position, bars), "2026-06-04");
    equal(stopHitOn(position, daily([100, 95])), "2026-06-02");
    equal(stopHitOn(position, bars.slice(0, 3)), null);
  });
  it("notices prices rewritten by a stock split", () => {
    equal(matchesHistory(position, daily([100, 98])), true);
    equal(matchesHistory(position, daily([50, 49])), false);
    equal(matchesHistory(position, daily([100])), true);
  });
});

describe("runTrendScan", () => {
  const bars = (n: number): Bar[] => daily(new Array<number>(n).fill(100));
  it("contains failures per company and also reads stocks held outside the themes", async () => {
    const asked: string[] = [];
    const provider = {
      companies: async (symbols: string[]) => {
        asked.push(...symbols);
        return symbols.filter((s) => s !== "NASDAQ:SNDK").map((s) => facts({ symbol: s.split(":")[1] as string, providerSymbol: s }));
      },
      history: async (symbol: string) => {
        if (symbol === "NASDAQ:MU") throw new Error("timed out");
        return symbol === "NASDAQ:WDC" ? bars(299) : bars(300);
      },
      closes: async (symbol: string) => {
        if (symbol === "TVC:GOLD") throw new Error("no gold today");
        return [{ date: "2025-06-05", close: 50 }, { date: "2026-06-05", close: 75 }];
      },
    };
    const other = confirmBuy(empty, { symbol: "XYZ", providerSymbol: "NYSE:XYZ", industry: null, sector: null, shares: 1, entryPrice: 100, entryDate: "2026-06-05", stop: 99.5, target: null });
    const { scan: result } = await runTrendScan(DEFAULT_CONFIG, { provider, positions: other.positions, now: () => NOW });
    const find = (s: string) => result.companies.find((c) => c.facts.symbol === s);
    equal(asked.includes("NYSE:XYZ"), true);
    equal([find("XYZ")?.theme, find("MU")?.price, find("WDC")?.price], [null, null, null]);
    equal(result.problems, ["NASDAQ:SNDK: the data source no longer knows this ticker", "MU: timed out", "Gold: no gold today"]);
    // One price that failed does not cost the others.
    equal([result.world?.map((w) => w.id), result.world?.[0]?.yearChange], [["oil", "gas", "copper", "dollar", "rates"], 50]);
    equal(Object.values(result.stopHits), ["2026-06-06"]);
    equal(evaluateTrends(result, [], other, DEFAULT_CONFIG, NOW).companies[0]?.label, "sell");
  });
});

describe("updateTrendLog", () => {
  it("notes real changes only", () => {
    const first = updateTrendLog(emptyTrendLog(), evaluate(), "2026-06-01", 1);
    equal([first.changes, first.labels.MU?.label], [[], "buy"]);
    equal(updateTrendLog(first, evaluate(), "2026-06-02", 2).changes, []);

    const crowded = scan();
    for (const c of crowded.companies) c.price = price({ aboveSma200Pct: 30 });
    const second = updateTrendLog(first, evaluate(crowded), "2026-06-03", 3);
    equal(second.changes.map((c) => [c.kind, c.name, c.from, c.to]), [["theme", "Memory and storage", "Growing", "Crowded"], ["company", "MU", "Buy", "Wait"]]);
    equal(second.labels.MU?.since, "2026-06-03");
  });

  it("does not report a purchase or a gap in the data as a change", () => {
    const first = updateTrendLog(emptyTrendLog(), evaluate(), "2026-06-01", 1);
    const bought = updateTrendLog(first, evaluate(scan(), [], holding()), "2026-06-02", 2);
    equal([bought.changes, bought.labels.MU?.label], [[], "hold"]);
    const gap = scan();
    for (const c of gap.companies) c.price = null;
    const missing = updateTrendLog(first, evaluate(gap), "2026-06-02", 2);
    equal([missing.changes, missing.labels.MU?.label], [[], "buy"]);
  });
});

describe("weeklyPayload", () => {
  it("gives only the last week's changes", () => {
    const log = { ...emptyTrendLog(), changes: [1, 9].map((days) => ({ at: NOW - days * DAY, date: "d", kind: "company" as const, name: `${days}`, from: "Wait", to: "Buy", reason: "" })) };
    const payload = weeklyPayload(scan(), evaluate(), log, NOW) as { changes_last_7_days: Array<{ what: string }>; themes: unknown[] };
    equal([payload.changes_last_7_days.map((c) => c.what), payload.themes.length], [["1"], 8]);
  });
});
