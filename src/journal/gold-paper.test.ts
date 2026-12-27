import { describe, it } from "node:test";

import { DEFAULT_CONFIG } from "../config.ts";
import type { Bar } from "../core/indicators.ts";
import { closeTo, equal } from "../core/testing.ts";
import type { GoldCandidate } from "../engine/gold.ts";
import { daily, facts, SESSION_ZERO } from "../engine/trend-testing.ts";
import { advanceGold, emptyGoldPaper, type GoldBuy, type GoldPaper, goldReport, goldSymbols, placeGoldOrders } from "./gold-paper.ts";

const DAY = 86_400_000;
const HOUR = 3_600_000;
const G = DEFAULT_CONFIG.gold;
const FREE = { commissionPerShare: 0, minCommission: 0, slippagePct: 0, financingPctPerYear: 0 };
/** A few hours after the first session. */
const PLACED = SESSION_ZERO + 8 * HOUR;
const index = daily([100, 100, 110, 120, 125]);

const buy = (over: Partial<GoldBuy> = {}): GoldBuy => ({ side: "buy", symbol: "A", providerSymbol: "NASDAQ:A", placedAt: PLACED, name: "A Inc.", sector: "S", industry: "I", score: 60, stake: 500, ...over });
const paperWith = (...orders: GoldPaper["orders"]): GoldPaper => ({ ...emptyGoldPaper(PLACED), orders });
const step = (paper: GoldPaper, bars: Bar[], market: Bar[] = index, costs = FREE): GoldPaper => advanceGold(paper, new Map([["NASDAQ:A", bars]]), market, G, costs);

const candidate = (symbol: string, score: number, sector = "S", industry = symbol): GoldCandidate => ({
  facts: { ...facts({ symbol, sector, industry }), totalAssets: 1, avgDollarVolume: 1, sma200: 1, yearReturnPct: 1 },
  score, parts: { cash: 0, profit: 0, size: 0, strength: 0 }, cashYieldPct: 5, profitOnAssetsPct: 5, excessYearPct: 5,
});

describe("advanceGold", () => {
  it("puts the stake and the same money in the index at the same open", () => {
    const paper = step(paperWith(buy()), daily([40, 50, 60, 75, 100]));
    const report = goldReport(paper, G);
    // Bought at 50, now 100: doubled. The index went from 100 to 125.
    equal(report.total, { invested: 500, value: 1000, indexValue: 625, returnPct: 100, indexReturnPct: 25 });
    equal([report.doubled, report.beatIndex, report.open[0]?.entryTime, paper.orders.length], [1, 1, SESSION_ZERO + DAY, 0]);
  });

  it("never fills at an open that was already past, and keeps the order until there is one", () => {
    const late = buy({ placedAt: SESSION_ZERO + DAY + 2 * HOUR });
    equal(step(paperWith(late), daily([40, 50, 60, 75, 100])).picks[0]?.entryPrice, 60);
    const waiting = step(paperWith(buy()), daily([40]), daily([100]));
    equal([waiting.picks.length, waiting.orders.length], [0, 1]);
  });

  it("drops an order whose session the stock did not trade in", () => {
    const paper = step(paperWith(buy()), daily([40, 50, 60]).filter((_, i) => i !== 1));
    equal([paper.picks.length, paper.orders.length], [0, 0]);
  });

  it("charges slippage and commission to the pick and nothing to the index", () => {
    const costs = { commissionPerShare: 0, minCommission: 1, slippagePct: 1, financingPctPerYear: 0 };
    const bought = step(paperWith(buy()), daily([50, 50, 50, 50, 50]), daily([100, 100, 100, 100, 100]), costs);
    // 499 buys shares at 50.50; they are worth 50 each.
    closeTo(goldReport(bought, G).total?.value, (499 / 50.5) * 50, 9);
    closeTo(goldReport(bought, G).total?.indexValue, 500, 9);
    const selling: GoldPaper = { ...bought, orders: [{ side: "sell", symbol: "A", providerSymbol: "NASDAQ:A", placedAt: SESSION_ZERO + 4 * DAY + HOUR, reason: "x" }] };
    const sold = step(selling, daily([50, 50, 50, 50, 50, 50]), daily([100, 100, 100, 100, 100, 100]), costs);
    closeTo(sold.picks[0]?.exit?.value, (499 / 50.5) * 49.5 - 1, 9);
  });

  it("gives the same record in one step or several", () => {
    const bars = daily([40, 50, 60, 75, 100]);
    let paper = paperWith(buy());
    for (const n of [2, 3, 5]) paper = step(paper, bars.slice(0, n), index.slice(0, n));
    equal(paper, step(paperWith(buy()), bars));
  });

  it("sells at the next open and freezes both sides that day", () => {
    const held = step(paperWith(buy()), daily([40, 50, 60]), index.slice(0, 3));
    const selling: GoldPaper = { ...held, orders: [{ side: "sell", symbol: "A", providerSymbol: "NASDAQ:A", placedAt: SESSION_ZERO + 2 * DAY + HOUR, reason: "Sales fell" }] };
    const report = goldReport(step(selling, daily([40, 50, 60, 40, 500])), G);
    equal(report.sold.map((p) => [p.value, p.indexValue, p.exit?.reason]), [[400, 600, "Sales fell"]]);
    equal([report.open.length, report.seasoned, report.beatIndex], [0, 1, 0]);
  });

  it("leaves the value unchanged by a split of the stock or the index fund", () => {
    const held = step(paperWith(buy()), daily([40, 50, 60]), index.slice(0, 3));
    // Both split 10 for 1: every past price is divided by ten.
    const after = step(held, daily([4, 5, 6, 7.5, 10]), daily([10, 10, 11, 12, 12.5]));
    closeTo(goldReport(after, G).total?.value, 1000, 9);
    closeTo(goldReport(after, G).total?.indexValue, 625, 9);
  });

  it("closes a pick that has no price any more at its last one, against the index of that day", () => {
    const held = step(paperWith(buy()), daily([40, 50, 60]), index.slice(0, 3));
    const long = daily(Array.from({ length: 40 }, (_, i) => index[i]?.close ?? 200));
    equal(advanceGold(held, new Map(), long.slice(0, 33), G, FREE).picks[0]?.exit, null);
    const closed = advanceGold(held, new Map(), long, G, FREE).picks[0];
    equal([closed?.exit?.price, closed?.exit?.value, closed?.exit?.indexValue, closed?.exit?.time], [60, 600, 550, SESSION_ZERO + 2 * DAY]);
  });
});

describe("placeGoldOrders", () => {
  const none = new Map<string, string>();
  const names = (paper: GoldPaper): string[] => paper.orders.map((o) => `${o.side} ${o.symbol}`);

  it("buys the best few a month with equal stakes, spread over industries and sectors", () => {
    const list = [candidate("A", 90, "S", "X"), candidate("B", 80, "S", "X"), candidate("C", 70, "S", "X"), ...["D", "E", "F", "G"].map((s, i) => candidate(s, 60 - i))];
    const paper = placeGoldOrders(emptyGoldPaper(PLACED), list, none, G, PLACED);
    equal(names(paper), ["buy A", "buy B", "buy D", "buy E", "buy F"]);
    equal(paper.orders.map((o) => (o.side === "buy" ? o.stake : 0)), [500, 500, 500, 500, 500]);
    const oneSector = placeGoldOrders(emptyGoldPaper(PLACED), list, none, { ...G, maxPerSector: 3, maxPerIndustry: 1 }, PLACED);
    equal(names(oneSector), ["buy A", "buy D", "buy E"]);
  });

  it("counts purchases of the last 30 days, and replaces orders instead of adding them", () => {
    const held = step(paperWith(buy(), buy({ symbol: "B", industry: "J" })), daily([40, 50, 60]));
    equal(held.picks.length, 2);
    const list = ["C", "D", "E", "F", "G", "H"].map((s, i) => candidate(s, 60 - i, s));
    const now = SESSION_ZERO + 3 * DAY;
    const once = placeGoldOrders(held, list, none, G, now);
    equal(names(once), ["buy C", "buy D", "buy E"]);
    equal(placeGoldOrders(once, list, none, G, now), once);
    equal(placeGoldOrders(held, list, none, G, now + 40 * DAY).orders.length, 5);
    equal(placeGoldOrders(held, list, none, { ...G, maxPicks: 3 }, now + 40 * DAY).orders.length, 1);
  });

  it("sells what broke, and does not buy it back within a year", () => {
    const held = step(paperWith(buy()), daily([40, 50, 60]), index.slice(0, 3));
    const now = SESSION_ZERO + 2 * DAY + HOUR;
    const selling = placeGoldOrders(held, [candidate("A", 90)], new Map([["A", "Sales fell"]]), G, now);
    equal(names(selling), ["sell A"]);
    const sold = step(selling, daily([40, 50, 60, 40, 50]));
    equal(names(placeGoldOrders(sold, [candidate("A", 90)], none, G, now + 100 * DAY)), []);
    equal(names(placeGoldOrders(sold, [candidate("A", 90)], none, G, now + 400 * DAY)), ["buy A"]);
  });

  it("asks for the prices of open picks and waiting orders only", () => {
    const held = step(paperWith(buy()), daily([40, 50, 60]), index.slice(0, 3));
    equal(goldSymbols(placeGoldOrders(held, [candidate("C", 50)], none, G, SESSION_ZERO + 3 * DAY)), ["NASDAQ:A", "NASDAQ:C"]);
  });
});

describe("goldReport", () => {
  it("says nothing before the first purchase", () => {
    const report = goldReport(emptyGoldPaper(PLACED), G);
    equal([report.total, report.withoutBest, report.best, report.seasoned], [null, null, null, 0]);
  });

  it("shows how much hangs on the best pick", () => {
    const paper = step(paperWith(buy(), buy({ symbol: "B", industry: "J" })), daily([40, 50, 60, 75, 100]));
    const flat = { ...paper, picks: paper.picks.map((p) => (p.symbol === "B" ? { ...p, close: 25 } : p)) };
    const report = goldReport(flat, G);
    equal([report.best, report.total?.returnPct, report.withoutBest?.returnPct, report.halved], ["A", 25, -50, 1]);
  });
});
