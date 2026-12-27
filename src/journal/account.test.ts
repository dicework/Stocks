import { describe, it } from "node:test";

import { DEFAULT_CONFIG } from "../config.ts";
import { closeTo, equal } from "../core/testing.ts";
import { type AccountRules, accountView, clusters } from "./account.ts";
import type { PaperPosition } from "./journal.ts";
import { journalReport } from "./report.ts";

const DAY = 86_400_000;
const T0 = Date.UTC(2026, 8, 1, 13, 30);
const at = (day: number): number => T0 + day * DAY;

/** An open position filled at 100 the session after its signal: 10 shares, limit 101, stop 95. */
function position(id: string, score: number, overrides: Partial<PaperPosition> = {}): PaperPosition {
  return {
    id,
    symbol: id,
    providerSymbol: `NASDAQ:${id}`,
    industry: `Industry ${id}`,
    sector: `Sector ${id}`,
    signalTime: at(0),
    plannedEntry: 100,
    maxEntry: 101,
    stop: 95,
    target: 110,
    shares: 10,
    status: "open",
    entryTime: at(1),
    entryPrice: 100,
    exitTime: null,
    exitPrice: null,
    exitReason: null,
    barsHeld: 1,
    netPnl: null,
    r: null,
    cancelReason: null,
    markPrice: 100,
    markTime: at(1),
    context: { scanDate: "2026-09-01", score, setup: "breakout", jevNews: "clear", deepVerdict: null, deepConviction: null },
    ...overrides,
  };
}

const closedAt = (day: number, netPnl: number, r: number): Partial<PaperPosition> => ({
  status: "closed",
  exitTime: at(day),
  exitPrice: 100,
  exitReason: "target",
  netPnl,
  r,
});

const rules = (overrides: Partial<AccountRules> = {}): AccountRules => ({
  equity: 10_000,
  leverage: 100,
  maxOpenPositions: 10,
  maxPositionsPerIndustry: 10,
  maxPositionsPerSector: 10,
  maxPortfolioHeatPct: 100,
  ...overrides,
});

const skippedIds = (view: ReturnType<typeof accountView>): string[] => view.skipped.map((s) => s.id);

describe("accountView", () => {
  it("fills the position limit with the best ranked orders of a scan", () => {
    const view = accountView([position("LOW", 60), position("TOP", 90), position("MID", 80)], rules({ maxOpenPositions: 2 }));
    equal(view.taken, ["TOP", "MID"]);
    equal(view.skipped, [{ id: "LOW", limit: "positions", reason: "The account already held 2 positions" }]);
  });

  it("frees a place once a position has closed by the next order's signal session", () => {
    const one = rules({ maxOpenPositions: 1 });
    const closedThatDay = accountView([position("A", 90, closedAt(3, 0, 0)), position("B", 90, { signalTime: at(3) })], one);
    equal(closedThatDay.taken, ["A", "B"]);
    const closedLater = accountView([position("A", 90, closedAt(4, 0, 0)), position("B", 90, { signalTime: at(3) })], one);
    equal(skippedIds(closedLater), ["B"]);
  });

  it("holds a cancelled order's place only within its own scan", () => {
    const cancelled = position("A", 90, { status: "cancelled", entryTime: null, entryPrice: null, markPrice: null });
    const view = accountView(
      [cancelled, position("B", 80), position("C", 80, { signalTime: at(1), entryTime: at(2) })],
      rules({ maxOpenPositions: 1 }),
    );
    equal(view.taken, ["A", "C"]);
    equal(skippedIds(view), ["B"]);
  });

  it("counts an earlier order still waiting to fill as held", () => {
    const pending = position("A", 90, { status: "pending", entryTime: null, entryPrice: null, markPrice: null });
    const view = accountView([pending, position("B", 90, { signalTime: at(1), entryTime: at(2) })], rules({ maxOpenPositions: 1 }));
    equal(skippedIds(view), ["B"]);
  });

  it("keeps the industry and sector limits", () => {
    const view = accountView(
      [
        position("A", 90, { industry: "Shipping", sector: "Transport" }),
        position("B", 80, { industry: "Shipping", sector: "Transport" }),
        position("C", 70, { industry: "Rail", sector: "Transport" }),
        position("D", 60, { industry: "Trucks", sector: "Transport" }),
      ],
      rules({ maxPositionsPerIndustry: 1, maxPositionsPerSector: 2 }),
    );
    equal(view.taken, ["A", "C"]);
    equal(view.skipped, [
      { id: "B", limit: "industry", reason: "The account already held 1 in Shipping" },
      { id: "D", limit: "sector", reason: "The account already held 2 in Transport" },
    ]);
  });

  it("measures total risk from the limit price until a fill is known, never from a later fill", () => {
    // $110 of room. Each order risks $60 at its 101 limit and $50 from its 100 fill.
    const view = accountView(
      [position("A", 90), position("B", 80), position("C", 90, { signalTime: at(2), entryTime: at(3) })],
      rules({ equity: 1_000, maxPortfolioHeatPct: 11 }),
    );
    // B: 60 + 60 > 110, although the fills it could not know of would make it 100.
    equal(view.skipped, [{ id: "B", limit: "heat", reason: "It would have put more than 11% of the account at risk" }]);
    // C: A is filled by then, so 50 + 60 = 110 exactly fits.
    equal(view.taken, ["A", "C"]);
  });

  it("keeps the buying power limit", () => {
    // $2,000 of buying power; each order takes $1,010 at its limit.
    const view = accountView([position("A", 90), position("B", 80)], rules({ equity: 1_000, leverage: 2 }));
    equal(view.skipped, [{ id: "B", limit: "buying-power", reason: "The account had too little buying power left" }]);
  });

  it("adds profit to the account only once it has been realised", () => {
    const tight = rules({ equity: 1_000, maxPortfolioHeatPct: 10 });
    // B risks 20 x (101 - 95) = $120, over 10% of $1,000 but within 10% of $1,500.
    const big = position("B", 90, { signalTime: at(2), entryTime: at(3), shares: 20 });
    equal(accountView([position("A", 90, closedAt(2, 500, 10)), big], tight).taken, ["A", "B"]);
    equal(skippedIds(accountView([position("A", 90, closedAt(2, 0, 0)), big], tight)), ["B"]);
  });

  it("sums the result of the trades it took only", () => {
    const view = accountView(
      [
        position("A", 90, closedAt(5, 200, 2)),
        position("B", 80, closedAt(5, -100, -1)),
        position("C", 70, { markPrice: 104 }),
        position("D", 60, { markPrice: 120 }),
      ],
      rules({ maxOpenPositions: 3 }),
    );
    equal(view.taken, ["A", "B", "C"]);
    closeTo(view.realizedPnl, 100, 12);
    equal(view.closedTrades, 2);
    closeTo(view.meanR, 0.5, 12);
    equal(view.openPositions, 1);
    closeTo(view.unrealizedPnl, 40, 12);
    // $50 from C's fill to its stop, on $10,100.
    closeTo(view.openRiskPct, (50 / 10_100) * 100, 12);
  });

  it("has no mean result before the first closed trade", () => {
    equal(accountView([position("A", 90)], rules()).meanR, null);
  });
});

describe("clusters", () => {
  it("lists open trades that share an industry, or a sector across industries, most risk first", () => {
    const rows = clusters(
      [
        position("S1", 90, { industry: "Marine Shipping", sector: "Transportation" }),
        position("S2", 90, { industry: "Marine Shipping", sector: "Transportation" }),
        position("S3", 90, { industry: "Marine Shipping", sector: "Transportation" }),
        position("S4", 90, { ...closedAt(3, 0, 0), industry: "Marine Shipping", sector: "Transportation" }),
        position("T1", 90, { industry: "Packaged Software", sector: "Technology Services" }),
        position("T2", 90, { industry: "IT Services", sector: "Technology Services" }),
        position("H1", 90, { industry: "Biotechnology", sector: "Health Technology" }),
      ],
      new Set(["S1", "T1", "H1"]),
      1_000,
    );
    // Each open trade risks 10 x (100 - 95) = $50, 5% of the account.
    equal(rows.length, 2);
    equal(rows[0]?.kind, "industry");
    equal(rows[0]?.name, "Marine Shipping");
    equal(rows[0]?.all.positions, 3);
    closeTo(rows[0]?.all.riskPct, 15, 12);
    equal(rows[0]?.account.positions, 1);
    closeTo(rows[0]?.account.riskPct, 5, 12);
    equal(rows[1]?.kind, "sector");
    equal(rows[1]?.name, "Technology Services");
    equal(rows[1]?.all.positions, 2);
    closeTo(rows[1]?.all.riskPct, 10, 12);
  });
});

describe("journalReport", () => {
  it("measures against the account size in settings, not the record's starting size", () => {
    const journal = { version: 1 as const, startingEquity: 10_000, positions: [position("A", 90, closedAt(3, 150, 3))] };
    const report = journalReport(journal, { ...DEFAULT_CONFIG.risk, equity: 2_500 });
    equal(report.startingEquity, 2_500);
    closeTo(report.realizedEquity, 2_650, 12);
    closeTo(report.performance?.totalReturnPct, 6, 12);
    equal(report.account.taken, ["A"]);
  });

  it("sums every open idea at its mark, leaving pending ones out", () => {
    const pending = position("C", 70, { status: "pending", entryTime: null, entryPrice: null, markPrice: 130 });
    const journal = { version: 1 as const, startingEquity: 2_500, positions: [position("A", 90, { markPrice: 104 }), position("B", 80, { markPrice: 97 }), pending] };
    // 10 x (104 - 100) + 10 x (97 - 100)
    closeTo(journalReport(journal, DEFAULT_CONFIG.risk).unrealizedPnl, 10, 12);
  });
});
