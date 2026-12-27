import { describe, it } from "node:test";

import { type GoldProvider, searchGold } from "./app-gold.ts";
import { DEFAULT_CONFIG } from "./config.ts";
import { equal, throwsMatching } from "./core/testing.ts";
import type { SmallCompanyFacts, SmallCompanySearch } from "./data/types.ts";
import { daily, facts, SESSION_ZERO } from "./engine/trend-testing.ts";
import { emptyGoldPaper } from "./journal/gold-paper.ts";

const DAY = 86_400_000;
const HOUR = 3_600_000;
const small = (symbol: string, over: Partial<SmallCompanyFacts> = {}): SmallCompanyFacts => ({
  ...facts({ symbol, industry: symbol, price: 50, marketCap: 1e9, revenueTtm: 4e8 + symbol.charCodeAt(0) }), totalAssets: 6e8, avgDollarVolume: 2e7, sma200: 45, yearReturnPct: 40, ...over,
});

/** A market of made-up companies; `sessions` days of prices have passed. */
function provider(companies: SmallCompanyFacts[], sessions: number, over: Partial<SmallCompanySearch> = {}): GoldProvider {
  const bars = (closes: number[]) => daily(closes).slice(0, sessions);
  return {
    smallCompanies: async () => ({ companies, found: companies.length, indexYearPct: 10, ...over }),
    companies: async (symbols) => companies.filter((c) => symbols.includes(c.providerSymbol)),
    history: async (symbol) => {
      if (symbol === "NASDAQ:BAD") throw new Error("no history");
      return symbol === DEFAULT_CONFIG.technical.benchmark ? bars([100, 100, 110, 120]) : bars([50, 50, 60, 75]);
    },
  };
}
const scanAt = (sessions: number): number => SESSION_ZERO + (sessions - 1) * DAY + 8 * HOUR;
const run = (companies: SmallCompanyFacts[], sessions: number, paper = emptyGoldPaper(0), over: Partial<SmallCompanySearch> = {}) =>
  searchGold(DEFAULT_CONFIG, provider(companies, sessions, over), paper, () => scanAt(sessions), () => undefined);

describe("searchGold", () => {
  it("plans on one day, buys at the next open, and sells when the business breaks", async () => {
    const first = await run([small("A"), small("B", { grossMarginPct: 5 })], 1);
    equal([first.scan.asOfDate, first.scan.candidates.map((c) => c.facts.symbol)], ["2026-06-01", ["A"]]);
    equal(first.paper.orders.map((o) => [o.side, o.symbol]), [["buy", "A"]]);
    const second = await run([small("A")], 2, first.paper);
    equal([second.paper.picks.map((p) => p.symbol), second.paper.orders], [["A"], []]);
    const third = await run([small("A", { salesGrowthTtmPct: -20 })], 3, second.paper);
    equal(third.paper.orders.map((o) => [o.side, o.symbol]), [["sell", "A"]]);
    const fourth = await run([small("A", { salesGrowthTtmPct: -20 })], 4, third.paper);
    equal(fourth.paper.picks[0]?.exit?.reason, "Sales of the last four quarters fell 20%");
  });

  it("reports a cut list, an unknown ticker and missing prices instead of hiding them", async () => {
    const { scan } = await run([small("A")], 1, emptyGoldPaper(0), { found: 5000 });
    equal(scan.problems, ["Only 1 of 5000 companies were read, the biggest first"]);
    const bad = await run([small("BAD")], 1);
    const next = await run([], 2, bad.paper);
    equal(next.scan.problems, ["NASDAQ:BAD: no history"]);
    const held = (await run([small("A")], 2, (await run([small("A")], 1)).paper)).paper;
    const gone = await run([], 3, held);
    equal([gone.scan.problems, gone.paper.picks[0]?.exit], [["NASDAQ:A: the data source no longer knows this ticker"], null]);
  });

  it("stops when the market's own change is unknown", async () => {
    let failed: unknown = null;
    await run([small("A")], 1, emptyGoldPaper(0), { indexYearPct: null }).catch((error: unknown) => { failed = error; });
    throwsMatching(() => { throw failed; }, /yearly change is missing/);
  });
});
