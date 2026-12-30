import { describe, it } from "node:test";

import { DEFAULT_CONFIG } from "../config.ts";
import { equal } from "../core/testing.ts";
import type { CompanyFacts } from "../data/types.ts";
import { daily, facts, price, SESSION_ZERO } from "../engine/trend-testing.ts";
import { advanceGold, emptyGoldPaper, goldReport } from "../journal/gold-paper.ts";
import { paperReport, startPaper } from "../journal/trend-paper.ts";
import { confirmBuy, emptyPortfolio, markPositions, type Portfolio, portfolioReport } from "../portfolio/portfolio.ts";
import { type DailyReportInput, dailyReport, outsideThemes, previousEntry } from "./daily-report.ts";
import { type DriverState, worldLines } from "../engine/world-rules.ts";
import { evaluateTrends, type TrendChange, type TrendScan } from "./trends.ts";

const T = DEFAULT_CONFIG.trends;
const DAY = 86_400_000;
const NOW = SESSION_ZERO + DAY / 2;
const empty = emptyPortfolio(T.equity);

/** Five growing memory companies; MU is a Buy, the others are held back by poor finances. */
function scan(over: Partial<Record<string, Partial<CompanyFacts>>> = {}, stopHits: Record<string, string> = {}): TrendScan {
  return {
    version: 1,
    asOfDate: "2026-06-01",
    generatedAt: NOW,
    market: { symbol: "AMEX:SPY", close: 110, sma: 100, smaPeriod: 200, pctFromSma: 10, regime: "healthy" },
    companies: ["MU", "SNDK", "WDC", "STX", "NTAP"].map((symbol) => ({
      theme: "memory",
      facts: facts({ symbol, ...(symbol === "MU" ? {} : { grossMarginPct: 5, operatingMarginPct: -50, freeCashFlowTtm: -900_000_000, salesGrowthPriorQuarterPct: 90 }), ...over[symbol] }),
      price: price({ excessLongPct: symbol === "MU" ? 30 : 5 }),
    })),
    stopHits,
    splitSuspects: [],
    problems: [],
  };
}

function report(over: Partial<DailyReportInput> = {}, s: TrendScan = scan(), portfolio: Portfolio = empty): string {
  const view = evaluateTrends(s, [], portfolio, DEFAULT_CONFIG, NOW);
  return dailyReport({ scan: s, view, changes: [], portfolio: portfolioReport(portfolio), paper: null, outside: [], gold: null, world: null, previous: null, repeated: false, now: NOW, ...over }, T);
}

const section = (text: string, n: number): string => (text.split(`\n## ${n}. `)[1] ?? "").split("\n## ")[0] ?? "";
const has = (text: string, part: string): void => equal(text.includes(part) ? part : text, part);
const grower = (symbol: string, over: Partial<CompanyFacts> = {}): CompanyFacts => facts({ symbol, marketCap: 5e9, ...over });

describe("dailyReport", () => {
  it("puts a Buy with its plan first, and says when nobody read the news", () => {
    const text = section(report(), 1);
    has(text, "**Buy** label: **MU**");
    has(text, "stop at $102.00");
    has(text, "ask for a news check before you act");
  });

  it("puts a Sell on an owned stock before any Buy", () => {
    const bought = confirmBuy(empty, { symbol: "WDC", providerSymbol: "NASDAQ:WDC", industry: null, sector: null, shares: 2, entryPrice: 100, entryDate: "2026-05-28", stop: 90, target: null });
    const held = markPositions(bought, new Map([["WDC", 110]]), NOW);
    const id = held.positions[0]?.id as string;
    const text = report({}, scan({}, { [id]: "2026-05-30" }), held);
    const first = section(text, 1);
    has(first, "**Sell** label on a stock you own: **WDC**");
    equal(first.indexOf("**Sell**") < first.indexOf("**Buy**"), true);
    // 90 is 18% below 110.
    has(section(text, 2), "| WDC | Sell | 2 at $100.00 | $110.00 | +10.0% | $90.00, 18% below the price |");
  });

  it("asks for a first look at the news of a company the owner holds, not at every company", () => {
    const bought = confirmBuy(empty, { symbol: "WDC", providerSymbol: "NASDAQ:WDC", industry: null, sector: null, shares: 2, entryPrice: 100, entryDate: "2026-05-28", stop: 90, target: null });
    has(section(report({}, scan(), bought), 1), "Ask for a news check of **WDC** (Grow Inc.), which you own: its news has not been checked yet.");
    equal(section(report(), 1).includes("Ask for a"), false);
  });

  it("warns about results due within a week for a company one could act on", () => {
    has(section(report({}, scan({ MU: { earningsDate: NOW + 6 * DAY } })), 1), "reports its results on 8 June 2026");
    equal(section(report({}, scan({ MU: { earningsDate: NOW + 8 * DAY } })), 1).includes("reports its results"), false);
  });

  it("says so when one share does not fit the account", () => {
    const config = { ...DEFAULT_CONFIG, trends: { ...T, equity: 200 } };
    const small = emptyPortfolio(200);
    const s = scan();
    const text = dailyReport(
      { scan: s, view: evaluateTrends(s, [], small, config, NOW), changes: [], portfolio: portfolioReport(small), paper: null, outside: [], gold: null, world: null, previous: null, repeated: false, now: NOW },
      config.trends,
    );
    has(text, "one share does not fit the risk limits of a $200.00 account");
  });

  it("says in a few lines how the world moved, and names what the owner holds", () => {
    const state = (id: DriverState["id"], value: number, yearChange: number | null): DriverState => ({ id, date: "2026-06-01", value, yearChange, monthChange: 0 });
    const shell = { symbol: "XOM", providerSymbol: "NYSE:XOM", industry: "Integrated Oil" };
    const text = section(report({ world: worldLines([state("copper", 5, 19.6), state("oil", 90, 42.4), state("rates", 5.03, 0.94)], [], [shell], T.world) }), 10);
    has(text, "- **Oil**: +42% in a year. Usually helps oil producers (**you own XOM**). Petrol, road transport");
    has(text, "- **US interest rates**: +0.9 points in a year, to 5.0%. Usually hurts property companies. Usually hurts electricity and water companies.");
    has(text, "No big move: Copper (+19.6% in a year).");
    has(text, "it changes no label");
    has(section(report(), 10), "could not be read today");
  });

  it("lists theme changes before company changes, and names what one company still misses", () => {
    const change = (kind: "company" | "theme", name: string): TrendChange => ({ at: NOW, date: "2026-06-01", kind, name, from: "A", to: "B", reason: "one | two" });
    const text = section(report({ changes: [change("company", "MU"), change("theme", "Robotics")] }), 3);
    equal(text.indexOf("Robotics") < text.indexOf("MU"), true);
    // The separator inside a reason must not break the table.
    has(text, "| one / two |");
    has(section(report({}, scan({ MU: { earningsDate: NOW + 3 * DAY } })), 4), "| MU | Grow Inc. |");
  });

  it("calls a company close to a Buy only when its score is within reach", () => {
    // Without growth figures MU keeps every other condition but loses 25 points and more.
    const far = section(report({}, scan({ MU: { salesGrowthQuarterPct: null, salesGrowthPriorQuarterPct: null, salesGrowthTtmPct: null } })), 4);
    equal(far.includes("| MU |"), false);
    has(far, "No company is close");
  });

  it("marks fast growers that were not there last time, new ones first, and points out a crowd", () => {
    const outside = ["AAA", "BBB", "CCC", "DDD"].map((s) => grower(s, { industry: "Marine Shipping" }));
    const previous = { asOfDate: "2026-05-29", at: NOW - 3 * DAY, outside: ["NASDAQ:AAA", "NASDAQ:BBB", "NASDAQ:CCC"] };
    const text = section(report({ outside, previous }), 6);
    has(text, "1 new since the last report");
    equal(text.indexOf("DDD (new)") < text.indexOf("AAA"), true);
    has(text, "Marine Shipping (4)");
    // The first report has nothing to compare with, so nothing is called new.
    equal(section(report({ outside }), 6).includes("(new)"), false);
    has(section(report({ outside: null }), 6), "The search failed today");
  });

  it("scales the example amount by each result", () => {
    const bars = daily([100, 100]);
    const paper = startPaper(10_000, { market: bars, growth: bars }, NOW);
    const later = { ...paper, curve: [...paper.curve, { time: NOW + DAY, equity: 9_500, market: 110, growth: 100 }] };
    const text = section(report({ paper: paperReport(later) }), 7);
    has(text, "| Following the labels | -5.0% | 5.0% | €475.00 |");
    has(text, "| S&P 500 fund | +10.0% | 0.0% | €550.00 |");
    has(text, "€500 would be");
  });

  it("says when there was no new trading day", () => {
    has(report({ repeated: true }), "No new trading day since the last report");
    equal(report().includes("No new trading day"), false);
  });
});

describe("outsideThemes", () => {
  const D = T.discovery;
  it("keeps only growers in no theme, the biggest first", () => {
    const found = [grower("AAA"), grower("BIG", { marketCap: 9e9 }), grower("MU")];
    equal(outsideThemes(found, D).map((f) => f.symbol), ["BIG", "AAA"]);
  });

  it("leaves out finance, preferred shares and anything with a figure missing or too low", () => {
    const out = [
      grower("FIN", { sector: "Finance" }),
      grower("DX/PC"),
      grower("NOG", { salesGrowthQuarterPct: null }),
      grower("SLOW", { salesGrowthTtmPct: D.minGrowthPct - 1 }),
      grower("NOC", { marketCap: null }),
      grower("THIN", { grossMarginPct: D.minGrossMarginPct - 1 }),
    ];
    equal(outsideThemes(out, D), []);
  });
});

describe("previousEntry", () => {
  it("compares with the trading day before, also when a day is repeated", () => {
    const entry = (asOfDate: string) => ({ asOfDate, at: 0, outside: [] });
    const entries = [entry("2026-05-29"), entry("2026-06-01"), entry("2026-05-28")];
    equal(previousEntry(entries, "2026-06-01")?.asOfDate, "2026-05-29");
    equal(previousEntry(entries, "2026-06-02")?.asOfDate, "2026-06-01");
    equal(previousEntry([], "2026-06-02"), null);
  });
});

describe("the Gold mines part of the report", () => {
  const G = DEFAULT_CONFIG.gold;
  const free = { commissionPerShare: 0, minCommission: 0, slippagePct: 0, financingPctPerYear: 0 };
  const found = { candidates: [1, 2, 3], funnel: [{ left: 2204 }, { left: 3 }], problems: ["NASDAQ:A: no history"] };
  const order = { side: "buy" as const, symbol: "A", providerSymbol: "NASDAQ:A", placedAt: SESSION_ZERO + 1, name: "A Inc.", sector: "S", industry: "I", score: 60, stake: 500 };

  it("names the planned purchases before there is a result", () => {
    const text = report({ gold: { scan: found, report: goldReport({ ...emptyGoldPaper(NOW), orders: [order] }, G) } });
    has(section(text, 8), "3 companies pass every rule, out of 2,204.");
    has(section(text, 8), "Nothing has been bought yet");
    has(section(text, 8), "Planned purchases at the next open: A (A Inc.).");
    has(section(text, 9), "Gold mines: NASDAQ:A: no history");
  });

  it("puts the picks next to the same money in the index", () => {
    const paper = advanceGold({ ...emptyGoldPaper(NOW), orders: [order] }, new Map([["NASDAQ:A", daily([40, 50, 100])]]), daily([100, 100, 110]), G, free);
    const text = section(report({ gold: { scan: found, report: goldReport(paper, G) } }), 8);
    has(text, "| The picks | $500 | $1,000 | +100.0% |");
    has(text, "| The same money in an S&P 500 fund | $500 | $550 | +10.0% |");
    has(text, "0 of the 20 picks needed");
  });

  it("says so when its scan failed", () => {
    has(section(report({ gold: null }), 8), "The scan failed today");
  });
});
