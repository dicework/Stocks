import { describe, it } from "node:test";

import { DEFAULT_CONFIG } from "../config.ts";
import type { Bar } from "../core/indicators.ts";
import { closeTo, equal, isNull, notNull } from "../core/testing.ts";
import type { Status } from "../engine/decision.ts";
import { type JevQuestionId, QUESTION_IDS, RED_FLAGS } from "../engine/jev.ts";
import type { ScanResult } from "../pipeline/scan.ts";
import {
  addScanObservations,
  awaitingPrices,
  emptyFollowUp,
  FIRST_CHECK_AFTER_DAYS,
  FOLLOW_UP_SESSIONS,
  FOLLOW_UP_VERSION,
  type FollowUpObservation,
  fillReturns,
  isCurrentFollowUp,
  type NewsGroup,
  observationsFromScan,
  REPEAT_AFTER_DAYS,
  summarizeFollowUp,
} from "./followup.ts";

const DAY = 86_400_000;
const T0 = Date.UTC(2026, 8, 1, 13, 30);
const funnel = DEFAULT_CONFIG.funnel;

function candidate(symbol: string, jev: object | null, time: number = T0, status: Status = "watch"): unknown {
  return {
    fundamentals: { symbol, providerSymbol: `NASDAQ:${symbol}` },
    technical: { snapshot: { time } },
    jev,
    decision: { status },
  };
}

const assessment = (detected: JevQuestionId[], flagged: boolean, headlineCount = 3, probabilities: Partial<Record<JevQuestionId, number>> = {}): object => ({
  headlineCount,
  detected,
  flagged,
  probabilities,
});

function scanOf(asOfDate: string, candidates: unknown[]): ScanResult {
  return { asOfDate, candidates } as unknown as ScanResult;
}

describe("the saved file", () => {
  it("is version 2, and a file of another version is not the current one", () => {
    equal(FOLLOW_UP_VERSION, 2);
    equal(emptyFollowUp(), { version: 2, lists: { momentum: [], dip: [] } });
    equal(isCurrentFollowUp(emptyFollowUp()), true);
    equal(isCurrentFollowUp({ version: 1 }), false);
    equal(isCurrentFollowUp({ version: "2" }), false);
    equal(isCurrentFollowUp({}), false);
    equal(isCurrentFollowUp(null), false);
  });
});

describe("observationsFromScan", () => {
  const flagProbabilities = { shareSale: 0.9, regulatorOrAccounting: 0.8, downgrade: 0.75, beatOrRaise: 0.1 };
  const scan = scanOf("2026-09-01", [
    candidate("FLAG", assessment(["shareSale", "downgrade", "regulatorOrAccounting"], true, 3, flagProbabilities), T0, "avoid"),
    candidate("CLEAR", assessment(["downgrade", "beatOrRaise"], false), T0, "ready"),
    candidate("QUIET", assessment([], false, 0)),
    candidate("UNREAD", null),
    candidate("OLD", { headlineCount: 4, detected: ["downgrade"] }),
  ]);
  const found = observationsFromScan(scan);

  it("follows each stock whose news was read, and skips unread and retired-schema assessments", () => {
    equal(
      found.map((o) => o.symbol),
      ["FLAG", "CLEAR", "QUIET"],
    );
  });

  it("maps the news outcome to the group", () => {
    equal(
      found.map((o) => o.group),
      ["flagged", "clear", "no_headlines"],
    );
  });

  it("keeps only the red flags as events, and only for flagged stocks", () => {
    equal(found.map((o) => o.events), [["shareSale", "regulatorOrAccounting"], [], []]);
  });

  it("records the id, the signal bar, the decision and empty results", () => {
    equal(found[0], {
      id: "FLAG-2026-09-01",
      symbol: "FLAG",
      providerSymbol: "NASDAQ:FLAG",
      scanDate: "2026-09-01",
      signalTime: T0,
      group: "flagged",
      events: ["shareSale", "regulatorOrAccounting"],
      probabilities: flagProbabilities,
      detected: ["shareSale", "downgrade", "regulatorOrAccounting"],
      status: "avoid",
      stockReturn: [null, null],
      marketReturn: [null, null],
      unpriced: null,
    });
    equal(found[1]?.status, "ready");
  });

  it("keeps every event Jev found and how sure it was, not only the red flags of a flagged stock", () => {
    equal(found[1]?.detected, ["downgrade", "beatOrRaise"]);
    equal(found[1]?.events, []);
    equal(found[0]?.probabilities.downgrade, 0.75);
    equal(found[2]?.probabilities, {});
    equal(found[2]?.detected, []);
  });

  it("copies the scan's answers instead of sharing them", () => {
    const own = observationsFromScan(scan);
    notNull(own[0]).detected.push("takeoverAgreed");
    equal(observationsFromScan(scan)[0]?.detected, ["shareSale", "downgrade", "regulatorOrAccounting"]);
  });
});

describe("addScanObservations", () => {
  const at = (days: number): number => T0 + days * DAY;
  const day = (days: number): string => new Date(at(days)).toISOString().slice(0, 10);
  const scanAt = (days: number, ...entries: Array<[string, boolean]>): ScanResult =>
    scanOf(
      day(days),
      entries.map(([symbol, flagged]) => candidate(symbol, assessment(flagged ? ["shareSale"] : [], flagged), at(days))),
    );
  const first = addScanObservations([], scanAt(0, ["X", false], ["Y", true]));

  it("counts a stock again in the same group only after 28 days", () => {
    equal(REPEAT_AFTER_DAYS, 28);
    const symbolsAfter = (days: number): string[] =>
      addScanObservations(first, scanAt(days, ["X", false])).filter((o) => o.scanDate === day(days)).map((o) => o.symbol);
    equal(symbolsAfter(1), []);
    equal(symbolsAfter(27), []);
    equal(symbolsAfter(28), []);
    equal(symbolsAfter(29), ["X"]);
  });

  it("keeps a stock that changed group inside the 28 days", () => {
    const next = addScanObservations(first, scanAt(10, ["Y", false], ["X", false]));
    equal(
      next.map((o) => `${o.symbol}:${o.group}:${o.scanDate}`),
      [`X:clear:${day(0)}`, `Y:flagged:${day(0)}`, `Y:clear:${day(10)}`],
    );
  });

  it("replaces a day that is run again instead of adding to it", () => {
    const again = addScanObservations(first, scanAt(0, ["Y", false], ["Z", false]));
    equal(
      again.map((o) => `${o.symbol}:${o.group}`),
      ["Y:clear", "Z:clear"],
    );
  });

  it("leaves other days alone when a day is replaced", () => {
    const later = addScanObservations(first, scanAt(40, ["X", false]));
    const again = addScanObservations(later, scanAt(40, ["Z", false]));
    equal(
      again.map((o) => o.id),
      [`X-${day(0)}`, `Y-${day(0)}`, `Z-${day(40)}`],
    );
  });

  it("sorts by signal time, then by symbol", () => {
    const next = addScanObservations([], scanAt(5, ["B", false], ["A", false]));
    const all = addScanObservations(next, scanAt(1, ["C", false], ["A", true]));
    equal(
      all.map((o) => `${o.symbol}:${o.signalTime === at(1) ? 1 : 5}`),
      ["A:1", "C:1", "A:5", "B:5"],
    );
  });
});

describe("fillReturns", () => {
  const bar = (day: number, close: number): Bar => ({ time: T0 + day * DAY, open: close, high: close, low: close, close, volume: 1 });
  const stockCloses = (days: number[]): Bar[] => days.map((d) => bar(d, d === 10 ? 110 : d === 20 ? 90 : 100));
  const range = (from: number, to: number): number[] => Array.from({ length: to - from + 1 }, (_, i) => from + i);
  const marketCloses = (days: number[]): Bar[] => days.map((d) => bar(d, d === 0 ? 400 : d === 10 ? 404 : d === 20 ? 420 : d < 0 ? 999 : 410));
  const waiting: FollowUpObservation = {
    id: "X-2026-09-01",
    symbol: "X",
    providerSymbol: "NASDAQ:X",
    scanDate: "2026-09-01",
    signalTime: T0,
    group: "clear",
    events: [],
    probabilities: {},
    detected: [],
    status: "watch",
    stockReturn: [null, null],
    marketReturn: [null, null],
    unpriced: null,
  };

  it("measures both horizons against the signal bar's close", () => {
    equal(FOLLOW_UP_SESSIONS, [10, 20]);
    const filled = fillReturns(waiting, stockCloses(range(0, 25)), marketCloses(range(0, 25)));
    closeTo(filled.stockReturn[0], 0.1, 12);
    closeTo(filled.stockReturn[1], -0.1, 12);
    closeTo(filled.marketReturn[0], 0.01, 12);
    closeTo(filled.marketReturn[1], 0.05, 12);
    isNull(filled.unpriced);
  });

  it("aligns the market by time, not by position, when the series differ in length", () => {
    const filled = fillReturns(waiting, stockCloses(range(0, 25)), marketCloses(range(-3, 30)));
    closeTo(filled.marketReturn[0], 0.01, 12);
    closeTo(filled.marketReturn[1], 0.05, 12);
  });

  it("aligns a market that is missing a day inside the span", () => {
    const market = marketCloses(range(0, 25).filter((d) => d !== 5));
    const filled = fillReturns(waiting, stockCloses(range(0, 25)), market);
    closeTo(filled.marketReturn[0], 0.01, 12);
    closeTo(filled.marketReturn[1], 0.05, 12);
  });

  it("leaves the market null when its bar for that day is missing, and fills it later", () => {
    const gap = fillReturns(waiting, stockCloses(range(0, 25)), marketCloses(range(0, 25).filter((d) => d !== 20)));
    closeTo(gap.stockReturn[1], -0.1, 12);
    isNull(gap.marketReturn[1]);
    closeTo(gap.marketReturn[0], 0.01, 12);
    const later = fillReturns(gap, stockCloses(range(0, 25)), marketCloses(range(0, 25)));
    closeTo(later.marketReturn[1], 0.05, 12);
  });

  it("leaves nothing for the market when its bar at the signal time is missing", () => {
    const filled = fillReturns(waiting, stockCloses(range(0, 25)), marketCloses(range(1, 25)));
    closeTo(filled.stockReturn[0], 0.1, 12);
    equal(filled.marketReturn, [null, null]);
  });

  it("leaves a horizon null until that many sessions have closed", () => {
    const filled = fillReturns(waiting, stockCloses(range(0, 14)), marketCloses(range(0, 14)));
    closeTo(filled.stockReturn[0], 0.1, 12);
    isNull(filled.stockReturn[1]);
    isNull(filled.marketReturn[1]);
    const none = fillReturns(waiting, stockCloses(range(0, 9)), marketCloses(range(0, 9)));
    equal(none.stockReturn, [null, null]);
  });

  it("keeps values that are already filled", () => {
    const done = fillReturns(waiting, stockCloses(range(0, 25)), marketCloses(range(0, 25)));
    const changed = range(0, 25).map((d) => bar(d, 50));
    equal(fillReturns(done, changed, changed), done);
  });

  it("marks a stock unpriced when there are bars after the signal but none at its time", () => {
    const filled = fillReturns(waiting, stockCloses(range(1, 25)), marketCloses(range(0, 25)));
    equal(filled.unpriced, "no price on the scan's day; the listing may have changed");
    equal(filled.stockReturn, [null, null]);
    equal(fillReturns(filled, stockCloses(range(0, 25)), marketCloses(range(0, 25))), filled);
  });

  it("waits, without marking it unpriced, when no bar after the signal exists yet", () => {
    const filled = fillReturns(waiting, stockCloses(range(-5, -1)), marketCloses(range(-5, 0)));
    equal(filled, waiting);
  });

  it("does not depend on the order of the bars", () => {
    const shuffled = stockCloses(range(0, 25)).reverse();
    const filled = fillReturns(waiting, shuffled, marketCloses(range(0, 25)));
    closeTo(filled.stockReturn[1], -0.1, 12);
  });
});

describe("awaitingPrices", () => {
  const base: FollowUpObservation = {
    id: "X-2026-09-01",
    symbol: "X",
    providerSymbol: "NASDAQ:X",
    scanDate: "2026-09-01",
    signalTime: T0,
    group: "clear",
    events: [],
    probabilities: {},
    detected: [],
    status: "watch",
    stockReturn: [null, null],
    marketReturn: [null, null],
    unpriced: null,
  };
  const now = T0 + FIRST_CHECK_AFTER_DAYS * DAY;

  it("takes unfilled observations that are at least 14 days old", () => {
    equal(awaitingPrices([base], now).length, 1);
    equal(awaitingPrices([base], now - 1).length, 0);
  });

  it("takes an observation with one horizon still open, not a finished or unpriceable one", () => {
    const part = { ...base, stockReturn: [0.1, null], marketReturn: [0.01, null] };
    const done = { ...base, stockReturn: [0.1, 0.2], marketReturn: [0.01, 0.02] };
    const lost = { ...base, unpriced: "gone" };
    equal(awaitingPrices([part, done, lost], now + 30 * DAY), [part]);
  });

  it("takes an observation whose market result is still missing", () => {
    const noMarket = { ...base, stockReturn: [0.1, 0.2], marketReturn: [0.01, null] };
    equal(awaitingPrices([noMarket], now), [noMarket]);
  });
});

describe("summarizeFollowUp", () => {
  const make = (
    symbol: string,
    group: NewsGroup,
    stock: Array<number | null>,
    market: Array<number | null>,
    extra: Partial<FollowUpObservation> = {},
  ): FollowUpObservation => ({
    id: `${symbol}-2026-09-01`,
    symbol,
    providerSymbol: `NASDAQ:${symbol}`,
    scanDate: "2026-09-01",
    signalTime: T0,
    group,
    events: [],
    probabilities: {},
    detected: [],
    status: "watch",
    stockReturn: stock,
    marketReturn: market,
    unpriced: null,
    ...extra,
  });

  const small = [
    make("A", "flagged", [-0.05, 0.01], [0.01, 0], { events: ["shareSale"] }),
    make("B", "flagged", [0.03, 0.02], [0.01, 0.01], { events: ["shareSale", "regulatorOrAccounting"] }),
    make("C", "flagged", [null, null], [null, null], { events: ["missOrGuidanceCut"] }),
    make("D", "clear", [0.04, 0.03], [0.01, 0.02]),
    make("E", "clear", [-0.02, 0.01], [0, 0.01]),
    make("F", "clear", [0.05, 0.02], [0.02, 0.02]),
    make("G", "no_headlines", [0.02, 0.03], [0.02, 0.01]),
    make("H", "clear", [null, null], [null, null], { unpriced: "gone" }),
  ];
  const summary = summarizeFollowUp(small, funnel);
  const ten = summary.horizons[0];
  const twenty = summary.horizons[1];

  it("totals the observations, those still waiting and those that can never be priced", () => {
    equal(summary.observations, 8);
    equal(summary.waiting, 1);
    equal(summary.unpriced, 1);
    equal(summary.horizons.map((h) => h.sessions), [10, 20]);
  });

  it("averages each group's move beyond the market and the share that beat it", () => {
    const h = notNull(ten);
    equal(h.groups.flagged.n, 2);
    closeTo(h.groups.flagged.meanExcessPct, -2, 10);
    closeTo(h.groups.flagged.beatMarketPct, 50, 10);
    equal(h.groups.clear.n, 3);
    closeTo(h.groups.clear.meanExcessPct, 4 / 3, 10);
    closeTo(h.groups.clear.beatMarketPct, (2 / 3) * 100, 10);
    equal(h.groups.no_headlines.n, 1);
    closeTo(h.groups.no_headlines.meanExcessPct, 0, 10);
    closeTo(h.groups.no_headlines.beatMarketPct, 0, 10);
  });

  it("computes the flagged-minus-clear gap with Welch's standard error and t", () => {
    const h = notNull(ten);
    closeTo(h.differencePct, -10 / 3, 10);
    closeTo(h.standardError, 13 / 3, 10);
    closeTo(h.t, -10 / 13, 10);
    equal(h.verdict, "too-few");
  });

  it("uses each horizon's own results", () => {
    const h = notNull(twenty);
    equal(h.groups.flagged.n, 2);
    closeTo(h.groups.flagged.meanExcessPct, 1, 10);
    closeTo(h.groups.clear.meanExcessPct, (1 + 0 + 0) / 3, 10);
  });

  it("lists the red flags found, in the app's order, with the stocks that carried each", () => {
    equal(
      notNull(ten).events.map((e) => e.event),
      ["shareSale", "missOrGuidanceCut", "regulatorOrAccounting"],
    );
    const [share, miss, regulator] = notNull(ten).events;
    equal(share?.n, 2);
    closeTo(share?.meanExcessPct, -2, 10);
    equal(miss?.n, 0);
    isNull(miss?.meanExcessPct);
    equal(regulator?.n, 1);
    closeTo(regulator?.meanExcessPct, 2, 10);
  });

  it("is empty-safe", () => {
    const none = summarizeFollowUp([], funnel);
    equal(none.observations, 0);
    const h = notNull(none.horizons[0]);
    equal(h.groups.flagged, { n: 0, meanExcessPct: null, beatMarketPct: null });
    isNull(h.differencePct);
    isNull(h.t);
    equal(h.verdict, "too-few");
    equal(h.events, []);
    equal(h.questions.length, 7);
    equal(h.questions.every((q) => q.yes.n === 0 && q.no.n === 0 && q.differencePct === null && q.verdict === "too-few"), true);
    equal(h.certainty.map((c) => [c.band, c.summary.n]), [["low", 0], ["unsure", 0], ["high", 0]]);
  });

  describe("each question and how sure Jev was", () => {
    const answered = (over: Partial<Record<JevQuestionId, number>>, olderScan: boolean): Partial<Record<JevQuestionId, number>> => ({
      ...Object.fromEntries(QUESTION_IDS.filter((id) => !(olderScan && id === "companySetback")).map((id) => [id, 0.05])),
      ...over,
    });
    /** A stock Jev read, with its excess over the market at both horizons (null while waiting) and its answers (0.05 where not given). */
    const seen = (
      symbol: string,
      group: NewsGroup,
      excess: [number, number] | null,
      over: Partial<Record<JevQuestionId, number>>,
      olderScan = false,
    ): FollowUpObservation => {
      const probabilities = answered(over, olderScan);
      const detected = QUESTION_IDS.filter((id) => (probabilities[id] ?? 0) >= 0.7);
      return make(symbol, group, excess === null ? [null, null] : [excess[0] / 100, excess[1] / 100], excess === null ? [null, null] : [0, 0], {
        probabilities,
        detected,
        events: group === "flagged" ? detected.filter((id) => RED_FLAGS.includes(id)) : [],
      });
    };
    const read = [
      seen("A", "flagged", [-4, 2], { shareSale: 0.9, downgrade: 0.2, companySetback: 0.1 }),
      seen("B", "flagged", [-2, 0], { shareSale: 0.8, missOrGuidanceCut: 0.75, companySetback: 0.6 }),
      seen("J", "flagged", [-3, 1], { regulatorOrAccounting: 0.7 }),
      seen("C", "clear", [1, 1], { shareSale: 0.5, downgrade: 0.9, companySetback: 0.8 }),
      seen("D", "clear", [3, -1], { shareSale: 0.3, missOrGuidanceCut: 0.2 }),
      seen("E", "clear", [5, 3], { shareSale: 0.29 }),
      seen("F", "clear", [-1, 2], {}),
      // Scanned before the setback question existed: it never answered it, which is not a No.
      seen("G", "clear", [2, 2], {}, true),
      // Flagged, but its 10 sessions have not passed.
      seen("H", "flagged", null, { shareSale: 0.95 }),
      // No headlines: nothing was asked, so it belongs to no question and no band.
      make("I", "no_headlines", [0.5, 0.5], [0, 0]),
    ];
    const at = (k: number, bands = funnel) => notNull(summarizeFollowUp(read, bands).horizons[k]);
    const question = (id: JevQuestionId, k = 0) => notNull(at(k).questions.find((q) => q.question === id));

    it("lists every question in the order they are asked", () => {
      equal(at(0).questions.map((q) => q.question), QUESTION_IDS);
      equal(QUESTION_IDS.length, 7);
    });

    it("splits stocks with headlines by Jev's Yes, and compares the two with Welch's t", () => {
      const share = question("shareSale");
      equal(share.yes.n, 2);
      closeTo(share.yes.meanExcessPct, -3, 10);
      closeTo(share.yes.beatMarketPct, 0, 10);
      equal(share.no.n, 6);
      closeTo(share.no.meanExcessPct, 7 / 6, 10);
      closeTo(share.no.beatMarketPct, (4 / 6) * 100, 10);
      closeTo(share.differencePct, -25 / 6, 10);
      // Yes: variance 2 over 2 stocks. No: sum of squares 49 - 6 * (7/6)^2 = 245/6, over 5, over 6 stocks.
      closeTo(share.standardError, Math.sqrt(85) / 6, 10);
      closeTo(share.t, -25 / Math.sqrt(85), 10);
      equal(share.verdict, "too-few");
    });

    it("leaves out a stock whose scan never asked the question, instead of counting it as No", () => {
      const setback = question("companySetback");
      equal(setback.yes.n, 1);
      closeTo(setback.yes.meanExcessPct, 1, 10);
      equal(setback.no.n, 6);
      closeTo(setback.no.meanExcessPct, -1 / 3, 10);
      closeTo(setback.differencePct, 4 / 3, 10);
      isNull(setback.standardError);
      isNull(setback.t);
      equal(question("downgrade").no.n, 7);
    });

    it("leaves out the stocks without headlines and those without a result yet", () => {
      const beat = question("beatOrRaise");
      equal(beat.yes.n, 0);
      isNull(beat.yes.meanExcessPct);
      equal(beat.no.n, 8);
      closeTo(beat.no.meanExcessPct, 1 / 8, 10);
      isNull(beat.differencePct);
    });

    it("uses each horizon's own results", () => {
      const share = question("shareSale", 1);
      closeTo(share.yes.meanExcessPct, 1, 10);
      closeTo(share.no.meanExcessPct, 4 / 3, 10);
      closeTo(share.differencePct, -1 / 3, 10);
    });

    it("groups stocks with headlines by their highest red-flag probability, at the boundaries", () => {
      equal(at(0).certainty.map((c) => c.band), ["low", "unsure", "high"]);
      const [low, unsure, high] = at(0).certainty.map((c) => c.summary);
      // Low: 0.29, 0.05, 0.05. Unsure: 0.5 and exactly 0.3. High: 0.9, 0.8 and exactly 0.7, plus 0.95 not yet measured.
      equal(low?.n, 3);
      closeTo(low?.meanExcessPct, 2, 10);
      closeTo(low?.beatMarketPct, (2 / 3) * 100, 10);
      equal(unsure?.n, 2);
      closeTo(unsure?.meanExcessPct, 2, 10);
      closeTo(unsure?.beatMarketPct, 100, 10);
      equal(high?.n, 3);
      closeTo(high?.meanExcessPct, -3, 10);
      closeTo(high?.beatMarketPct, 0, 10);
    });

    it("takes the cut points it is given", () => {
      const [low, unsure, high] = at(0, { ...funnel, jevUnsureFrom: 0.5, jevFlagProbability: 0.9 }).certainty.map((c) => c.summary);
      equal([low?.n, unsure?.n, high?.n], [4, 3, 1]);
      closeTo(low?.meanExcessPct, 9 / 4, 10);
      closeTo(unsure?.meanExcessPct, -4 / 3, 10);
      closeTo(high?.meanExcessPct, -4, 10);
    });

    it("uses each horizon's own results for the bands too", () => {
      const [low, unsure, high] = at(1).certainty.map((c) => c.summary);
      closeTo(low?.meanExcessPct, 7 / 3, 10);
      closeTo(unsure?.meanExcessPct, 0, 10);
      closeTo(unsure?.beatMarketPct, 50, 10);
      closeTo(high?.meanExcessPct, 1, 10);
    });
  });

  describe("verdict", () => {
    const ramp = (from: number, count = 30): number[] => Array.from({ length: count }, (_, i) => from + 0.1 * i);
    const group = (name: NewsGroup, excess: number[]): FollowUpObservation[] =>
      excess.map((x, i) => make(`${name}${i}`, name, [x / 100, null], [0, null]));
    // Two ramps of 30 values 0.1 apart: sample variance 0.01 * 30 * 31 / 12 = 0.775 each.
    const standardError = Math.sqrt((2 * 0.775) / 30);
    const verdictOf = (flagged: number[], clear: number[]) =>
      notNull(summarizeFollowUp([...group("flagged", flagged), ...group("clear", clear)], funnel).horizons[0]);

    it("says flagged stocks did worse when t is below -1.96", () => {
      const h = verdictOf(ramp(-4), ramp(1));
      equal(h.verdict, "worse");
      closeTo(h.differencePct, -5, 9);
      closeTo(h.standardError, standardError, 9);
      closeTo(h.t, -5 / standardError, 8);
    });

    it("says flagged stocks did better when t is above 1.96", () => {
      const h = verdictOf(ramp(1), ramp(-4));
      equal(h.verdict, "better");
      closeTo(h.t, 5 / standardError, 8);
    });

    it("says no difference when the gap is within chance", () => {
      const h = verdictOf(ramp(0), ramp(0.1));
      equal(h.verdict, "no-difference");
      closeTo(h.t, -0.1 / standardError, 8);
      equal(verdictOf(ramp(0), ramp(0)).verdict, "no-difference");
    });

    it("offers no verdict while either group has fewer than 30 stocks", () => {
      equal(verdictOf(ramp(-4), ramp(1, 29)).verdict, "too-few");
      equal(verdictOf(ramp(-4, 29), ramp(1)).verdict, "too-few");
    });

    it("offers no verdict when the stocks all moved the same", () => {
      const h = verdictOf(Array(30).fill(-1), Array(30).fill(1));
      equal(h.standardError, 0);
      isNull(h.t);
      equal(h.verdict, "too-few");
    });

    it("gives a question's Yes against No the same verdict as flagged against clear", () => {
      const asked = (name: string, excess: number[], yes: boolean): FollowUpObservation[] =>
        excess.map((x, i) =>
          make(`${name}${i}`, "clear", [x / 100, null], [0, null], {
            probabilities: { companySetback: yes ? 0.9 : 0.1 },
            detected: yes ? ["companySetback"] : [],
          }),
        );
      const h = notNull(summarizeFollowUp([...asked("y", ramp(-4), true), ...asked("n", ramp(1), false)], funnel).horizons[0]);
      const q = notNull(h.questions.find((x) => x.question === "companySetback"));
      equal([q.yes.n, q.no.n], [30, 30]);
      equal(q.verdict, "worse");
      closeTo(q.differencePct, -5, 9);
      closeTo(q.standardError, standardError, 9);
      closeTo(q.t, -5 / standardError, 8);
    });
  });
});
