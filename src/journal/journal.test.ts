import { describe, it } from "node:test";

import { type AppConfig, DEFAULT_CONFIG } from "../config.ts";
import type { Bar } from "../core/indicators.ts";
import { closeTo, equal } from "../core/testing.ts";
import {
  addSignal,
  advancePosition,
  compareLayers,
  emptyJournal,
  equityCurve,
  type Journal,
  type NewSignal,
  realizedEquity,
  withoutPendingFrom,
} from "./journal.ts";

const DAY = 86_400_000;
const T0 = Date.UTC(2026, 8, 1, 13, 30);
const config: AppConfig = {
  ...DEFAULT_CONFIG,
  costs: { commissionPerShare: 0, minCommission: 0, slippagePct: 0, financingPctPerYear: 0 },
  journal: { autoPaperTrade: true, maxHoldingDays: 5 },
};

const bar = (day: number, open: number, high: number, low: number, close: number): Bar => ({
  time: T0 + day * DAY,
  open,
  high,
  low,
  close,
  volume: 1_000_000,
});

function signal(symbol = "TEST", overrides: Partial<NewSignal> = {}): NewSignal {
  return {
    symbol,
    providerSymbol: `NASDAQ:${symbol}`,
    industry: "Software",
    sector: "Technology Services",
    signalTime: T0,
    plannedEntry: 100,
    maxEntry: 101,
    stop: 95,
    target: 110,
    shares: 20,
    context: {
      scanDate: "2026-09-01",
      score: 70,
      setup: "breakout",
      jevNews: "clear",
      deepVerdict: null,
      deepConviction: null,
    },
    ...overrides,
  };
}

function positionOf(journal: Journal) {
  const p = journal.positions[0];
  if (p === undefined) throw new Error("no position");
  return p;
}

describe("advancePosition", () => {
  const pending = positionOf(addSignal(emptyJournal(10_000), signal()));

  it("stays pending until the next session prints", () => {
    equal(advancePosition(pending, [bar(0, 99, 100, 98, 100)], config).status, "pending");
  });

  it("cancels when the next open gaps above the limit", () => {
    const p = advancePosition(pending, [bar(1, 102, 104, 101.5, 103)], config);
    equal(p.status, "cancelled");
    equal(p.entryPrice, null);
  });

  it("fills at the next open and stops out at -1R", () => {
    const p = advancePosition(pending, [bar(1, 100, 101, 99, 100), bar(2, 99, 99.5, 94, 95)], config);
    equal(p.status, "closed");
    closeTo(p.entryPrice, 100, 12);
    equal(p.exitReason, "stop");
    closeTo(p.r, -1, 12);
    closeTo(p.netPnl, -100, 12);
    equal(p.barsHeld, 2);
  });

  it("takes profit at the target at +2R", () => {
    const p = advancePosition(pending, [bar(1, 100, 104, 99, 103), bar(2, 104, 111, 103, 109)], config);
    equal(p.exitReason, "target");
    closeTo(p.r, 2, 12);
  });

  it("closes at the session close once the holding limit is reached", () => {
    const bars = [1, 2, 3, 4, 5, 6].map((d) => bar(d, 100, 102, 98, 101));
    const p = advancePosition(pending, bars, config);
    equal(p.exitReason, "time");
    equal(p.barsHeld, 5);
    closeTo(p.exitPrice, 101, 12);
    closeTo(p.r, 0.2, 12);
  });

  it("marks an open position at the latest close", () => {
    const p = advancePosition(pending, [bar(1, 100, 104, 99, 103), bar(2, 104, 106, 103, 105)], config);
    closeTo(p.markPrice, 105, 12);
    equal(p.markTime, T0 + 2 * DAY);
  });

  it("gives the same answer when run again on the same bars", () => {
    const bars = [bar(1, 100, 104, 99, 103), bar(2, 104, 106, 103, 105)];
    const once = advancePosition(pending, bars, config);
    const twice = advancePosition(once, bars, config);
    equal(twice, once);
    equal(once.status, "open");
  });

  it("ignores bars at or before the signal", () => {
    const p = advancePosition(pending, [bar(0, 50, 200, 10, 100), bar(1, 100, 101, 99, 100)], config);
    equal(p.status, "open");
    closeTo(p.entryPrice, 100, 12);
  });
});

describe("journal bookkeeping", () => {
  it("refuses a second live position in the same symbol", () => {
    const j = addSignal(addSignal(emptyJournal(10_000), signal()), signal("TEST", { signalTime: T0 + DAY }));
    equal(j.positions.length, 1);
  });

  it("drops only that day's unfilled orders when the day is re-scanned", () => {
    let j = addSignal(emptyJournal(10_000), signal("TODAY"));
    j = addSignal(j, signal("OLDER", { context: { ...signal().context, scanDate: "2026-08-31" } }));
    const filled = advancePosition(j.positions[0]!, [bar(1, 100, 104, 99, 103)], config);
    const withFilled = { ...j, positions: [filled, j.positions[1]!] };

    equal(withoutPendingFrom(j, "2026-09-01").positions.map((p) => p.symbol), ["OLDER"]);
    // A position that already filled stays, whatever day it came from.
    equal(withoutPendingFrom(withFilled, "2026-09-01").positions.map((p) => p.symbol), ["TODAY", "OLDER"]);
  });

  it("books realised profit into equity and the curve", () => {
    let j = addSignal(emptyJournal(10_000), signal());
    const closed = advancePosition(positionOf(j), [bar(1, 100, 104, 99, 103), bar(2, 104, 111, 103, 109)], config);
    j = { ...j, positions: [closed] };
    closeTo(realizedEquity(j), 10_200, 12);
    const curve = equityCurve(j);
    equal(curve.length, 2);
    closeTo(curve[1]?.equity, 10_200, 12);
  });

  it("groups closed trades by what each layer said", () => {
    let j = emptyJournal(10_000);
    j = addSignal(j, signal("WIN"));
    j = addSignal(j, signal("LOSS", { context: { ...signal().context, jevNews: "flagged" } }));
    const win = advancePosition(j.positions[0]!, [bar(1, 100, 104, 99, 103), bar(2, 104, 111, 103, 109)], config);
    const loss = advancePosition(j.positions[1]!, [bar(1, 100, 101, 99, 100), bar(2, 99, 99.5, 94, 95)], config);
    const rows = compareLayers({ ...j, positions: [win, loss] });
    const clear = rows.find((r) => r.layer === "jev" && r.group === "clear");
    const flagged = rows.find((r) => r.layer === "jev" && r.group === "flagged");
    closeTo(clear?.meanR, 2, 12);
    closeTo(flagged?.meanR, -1, 12);
  });

  it("tells Claude's trades from Codex's, and leaves out trades Codex never saw", () => {
    const context = (over: object) => ({ context: { ...signal().context, ...over } });
    let j = addSignal(emptyJournal(10_000), signal("BOTH", context({ deepVerdict: "neutral", codexVerdict: "argues_against" })));
    j = addSignal(j, signal("OLD", context({ deepVerdict: "neutral" })));
    const closed = j.positions.map((p) => advancePosition(p, [bar(1, 100, 104, 99, 103), bar(2, 104, 111, 103, 109)], config));
    const rows = compareLayers({ ...j, positions: closed }).filter((r) => r.layer !== "jev");
    equal(rows.map((r) => [r.layer, r.group, r.trades]), [["claude", "neutral", 2], ["codex", "argues_against", 1]]);
  });

  it("leaves out entries recorded under the retired Jev questions", () => {
    const legacy = { ...signal().context, jevNews: undefined, jevAction: "skip" } as unknown as NewSignal["context"];
    let j = addSignal(emptyJournal(10_000), signal("OLD", { context: legacy }));
    j = { ...j, positions: [advancePosition(j.positions[0]!, [bar(1, 100, 104, 99, 103), bar(2, 104, 111, 103, 109)], config)] };
    equal(compareLayers(j).filter((r) => r.layer === "jev").length, 0);
  });
});
