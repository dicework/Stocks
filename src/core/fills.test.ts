import { describe, it } from "node:test";

import type { CostConfig } from "../config.ts";
import { commission, nightsHeld, settleLong, simulateEntry, simulateExit } from "./fills.ts";
import type { Bar } from "./indicators.ts";
import { closeTo, equal, isNull, notNull, throwsMatching } from "./testing.ts";

const bar = (open: number, high: number, low: number, close: number): Bar => ({ time: 0, open, high, low, close, volume: 1 });
const noCosts: CostConfig = { commissionPerShare: 0, minCommission: 0, slippagePct: 0, financingPctPerYear: 0 };

describe("simulateEntry", () => {
  const plan = { stop: 95, target: 110, maxEntry: 101 };

  it("fills at the open when it is inside the limit", () => {
    const e = simulateEntry(bar(100.5, 102, 99, 101), plan);
    equal(e.filled, true);
    if (e.filled) closeTo(e.price, 100.5, 12);
  });

  it("cancels when the open gaps above the limit", () => {
    equal(simulateEntry(bar(102, 103, 101.5, 102), plan).filled, false);
  });

  it("cancels when the open is already at the stop", () => {
    equal(simulateEntry(bar(95, 96, 94, 95), plan).filled, false);
  });
});

describe("simulateExit", () => {
  it("does nothing on a quiet bar", () => {
    isNull(simulateExit(bar(100, 102, 98, 101), 95, 110, false));
  });

  it("exits at the stop when the low touches it", () => {
    const x = notNull(simulateExit(bar(100, 101, 94, 96), 95, 110, false));
    equal(x.reason, "stop");
    closeTo(x.price, 95, 12);
  });

  it("exits at the open, below the stop, on a gap down", () => {
    const x = notNull(simulateExit(bar(92, 93, 90, 91), 95, 110, false));
    equal(x.reason, "gap-stop");
    closeTo(x.price, 92, 12);
  });

  it("exits at the target when the high reaches it", () => {
    const x = notNull(simulateExit(bar(105, 111, 104, 109), 95, 110, false));
    equal(x.reason, "target");
    closeTo(x.price, 110, 12);
  });

  it("takes the better open on a gap up through the target", () => {
    const x = notNull(simulateExit(bar(112, 113, 111, 112), 95, 110, false));
    equal(x.reason, "gap-target");
    closeTo(x.price, 112, 12);
  });

  it("assumes the stop printed first when a bar spans both levels", () => {
    const x = notNull(simulateExit(bar(100, 111, 94, 105), 95, 110, false));
    equal(x.reason, "stop");
  });

  it("skips the gap checks on the entry bar", () => {
    // Entered at this open of 100; only the intrabar range can trigger an exit.
    isNull(simulateExit(bar(100, 104, 97, 103), 95, 110, true));
    equal(notNull(simulateExit(bar(100, 104, 94, 96), 95, 110, true)).reason, "stop");
  });
});

describe("commission", () => {
  const costs: CostConfig = { commissionPerShare: 0.005, minCommission: 1, slippagePct: 0, financingPctPerYear: 0 };
  it("charges the per-share rate above the minimum", () => {
    closeTo(commission(1_000, costs), 5, 12);
  });
  it("charges the minimum on small orders", () => {
    closeTo(commission(10, costs), 1, 12);
  });
});

describe("settleLong", () => {
  it("is exactly -1R at the stop without costs", () => {
    const t = settleLong(20, 100, 95, 95, noCosts);
    closeTo(t.netPnl, -100, 12);
    closeTo(t.r, -1, 12);
  });

  it("is exactly +2R at a 2R target without costs", () => {
    const t = settleLong(20, 100, 110, 95, noCosts);
    closeTo(t.netPnl, 200, 12);
    closeTo(t.r, 2, 12);
  });

  it("charges slippage on both sides and commission on both orders", () => {
    const costs: CostConfig = { commissionPerShare: 0.005, minCommission: 1, slippagePct: 0.1, financingPctPerYear: 0 };
    const t = settleLong(20, 100, 110, 95, costs);
    closeTo(t.entryFill, 100.1, 12);
    closeTo(t.exitFill, 109.89, 12);
    closeTo(t.grossPnl, 20 * (109.89 - 100.1), 9);
    closeTo(t.costs, 2, 12);
    closeTo(t.netPnl, 20 * (109.89 - 100.1) - 2, 9);
    // Risk after the fill is 20 * (100.1 - 95) = 102.
    closeTo(t.r, (20 * (109.89 - 100.1) - 2) / 102, 9);
  });

  it("makes a gap-down stop worse than -1R", () => {
    const t = settleLong(20, 100, 92, 95, noCosts);
    closeTo(t.r, -1.6, 12);
  });

  it("rejects fractional share counts", () => {
    throwsMatching(() => settleLong(1.5, 100, 110, 95, noCosts), /positive integer/);
  });

  it("charges financing for every night held, on a 360-day year", () => {
    const cfd: CostConfig = { ...noCosts, financingPctPerYear: 7.2 };
    // 20 shares at 100 for 10 nights at 7.2% a year: 2000 * 0.072 * 10 / 360 = 4.
    const t = settleLong(20, 100, 110, 95, cfd, 10);
    closeTo(t.financing, 4, 12);
    closeTo(t.netPnl, 200 - 4, 12);
    closeTo(t.r, (200 - 4) / 100, 12);
    closeTo(settleLong(20, 100, 110, 95, cfd, 0).financing, 0, 12);
    closeTo(settleLong(20, 100, 110, 95, noCosts, 10).financing, 0, 12);
  });
});

describe("nightsHeld", () => {
  const at = (iso: string): number => Date.parse(iso);
  it("counts calendar nights, weekends included", () => {
    equal(nightsHeld(at("2026-09-18T13:30:00Z"), at("2026-09-18T13:30:00Z")), 0);
    // Friday to Monday is three nights.
    equal(nightsHeld(at("2026-09-18T13:30:00Z"), at("2026-09-21T13:30:00Z")), 3);
  });
  it("is not thrown off by a daylight-saving change", () => {
    // New York falls back on 2026-11-01, so this "day" is 25 hours long.
    equal(nightsHeld(at("2026-10-30T13:30:00Z"), at("2026-11-02T14:30:00Z")), 3);
  });
});
