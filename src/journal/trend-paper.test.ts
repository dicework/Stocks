import { describe, it } from "node:test";

import { type AppConfig, DEFAULT_CONFIG } from "../config.ts";
import type { Bar } from "../core/indicators.ts";
import { closeTo, equal } from "../core/testing.ts";
import { daily, facts, price, SESSION_ZERO } from "../engine/trend-testing.ts";
import type { CompanyView, TrendScan, TrendView } from "../pipeline/trends.ts";
import { advancePaper, type BuyOrder, fitPaper, observeLabels, paperReport, placeOrders, startPaper, type TrendPaper } from "./trend-paper.ts";

const DAY = 86_400_000;
const free: AppConfig = { ...DEFAULT_CONFIG, costs: { commissionPerShare: 0, minCommission: 0, slippagePct: 0, financingPctPerYear: 0 } };
const HOUR = 3_600_000;

const market = daily([100, 101, 102, 103, 104]);
const growth = daily([200, 200, 210, 220, 180]);
const upTo = (n: number) => ({ market: market.slice(0, n), growth: growth.slice(0, n) });
/** The first scan, a few hours after the first session. */
const PLACED = SESSION_ZERO + 8 * HOUR;

const buy = (over: Partial<BuyOrder> = {}): BuyOrder => ({
  side: "buy", symbol: "MU", providerSymbol: "NASDAQ:MU", placedAt: PLACED, theme: "memory", shares: 10, maxEntry: 55, stop: 40, score: 75, reviewed: false, ...over,
});
const started = (orders: TrendPaper["orders"]): TrendPaper => ({ ...startPaper(10_000, upTo(1), PLACED), orders });
const run = (paper: TrendPaper, bars: Bar[], n = 5, config: AppConfig = free): TrendPaper => advancePaper(paper, new Map([["NASDAQ:MU", bars]]), upTo(n), config);

describe("fitPaper", () => {
  it("takes over a new account size only while nothing has been bought", () => {
    const idle = run(started([]), daily([50, 50, 50, 50, 50]));
    const fitted = fitPaper(idle, 25_000);
    equal([fitted.startingEquity, fitted.cash, new Set(fitted.curve.map((p) => p.equity)).size, paperReport(fitted).paper.returnPct], [25_000, 25_000, 1, 0]);
    equal(fitted.curve.map((p) => p.market), idle.curve.map((p) => p.market));
    const holding = run(started([buy()]), daily([50, 50, 55, 60, 60]));
    equal(fitPaper(holding, 25_000), holding);
    const stoppedOut = run(started([buy()]), daily([50, 50, 38, 38, 38]));
    equal([stoppedOut.holdings.length, stoppedOut.trades.length], [0, 1]);
    equal(fitPaper(stoppedOut, 25_000), stoppedOut);
  });
});

describe("advancePaper", () => {
  it("buys at the next open and marks every session next to both indexes", () => {
    const paper = run(started([buy()]), daily([50, 50, 55, 60, 60]));
    equal(paper.holdings.map((h) => [h.symbol, h.shares, h.entryPrice]), [["MU", 10, 50]]);
    equal(paper.curve.map((p) => p.equity), [10_000, 10_000, 10_050, 10_100, 10_100]);
    equal(paper.curve.map((p) => [p.market, p.growth]).at(-1), [104, 180]);
    const report = paperReport(paper);
    closeTo(report.paper.returnPct, 1, 9);
    closeTo(report.market.returnPct, 4, 9);
    closeTo(report.growth.returnPct, -10, 9);
    closeTo(report.growth.drawdownPct, (1 - 180 / 220) * 100, 9);
    equal(report.sessions, 4);
  });

  it("never fills at an open that was already past when the order was placed", () => {
    // Placed two hours into the second session, whose open is history by then.
    const paper = run(started([buy({ placedAt: SESSION_ZERO + DAY + 2 * HOUR })]), daily([50, 50, 54, 60, 60]));
    equal(paper.holdings[0]?.entryPrice, 54);
  });

  it("gives the same record in one step or several", () => {
    const bars = daily([50, 50, 55, 38, 60]);
    const once = run(started([buy()]), bars);
    const steps = [2, 3, 4, 5].reduce((p, n) => run(p, bars.slice(0, n), n), started([buy()]));
    equal(steps, once);
    equal(run(once, bars), once);
  });

  it("skips a price above the limit or at the stop, and what the cash does not cover", () => {
    equal(run(started([buy()]), daily([50, 56, 50, 50, 50])).holdings, []);
    equal(run(started([buy()]), daily([50, 40, 50, 50, 50])).holdings, []);
    equal(run(started([buy({ shares: 300 })]), daily([50, 50, 50, 50, 50])).holdings, []);
    // The order is used up by the first open after it, whether or not it fills.
    equal(run(started([buy()]), daily([50, 56, 50, 50, 50])).orders, []);
  });

  it("sells at the stop, or at a worse open", () => {
    const touched = run(started([buy()]), daily([50, 50, 50, 50, 50], SESSION_ZERO, { 2: { low: 39 } }));
    equal(touched.trades.map((t) => [t.exitPrice, t.pnl, t.reason]), [[40, -100, "Reached its stop"]]);
    const gapped = run(started([buy()]), daily([50, 50, 30, 50, 50]));
    equal(gapped.trades.map((t) => [t.exitPrice, t.pnl, t.reason]), [[30, -200, "Opened below its stop"]]);
    equal(gapped.cash, 9_800);
  });

  it("sells at the next open when a rule says so, waiting while the stock does not trade", () => {
    const held = run(started([buy()]), daily([50, 50]), 2);
    const sell: TrendPaper = { ...held, orders: [{ side: "sell", symbol: "MU", providerSymbol: "NASDAQ:MU", placedAt: SESSION_ZERO + DAY + 8 * HOUR, reason: "It closed below its 200-day average" }] };
    const bars = daily([50, 50, 60, 70, 80]);
    equal(run(sell, bars).trades.map((t) => [t.exitPrice, t.returnPct]), [[60, 20]]);
    equal(run(sell, bars.filter((_, i) => i !== 2)).trades.map((t) => t.exitPrice), [70]);
  });

  it("pays slippage and commission both ways, and the cash agrees with the result", () => {
    const costs: AppConfig = { ...DEFAULT_CONFIG, costs: { commissionPerShare: 0, minCommission: 1, slippagePct: 1, financingPctPerYear: 0 } };
    const paper = run(started([buy()]), daily([50, 50, 50, 30, 50]), 5, costs);
    // In at 50.5, out at 29.7: 208 lost, plus two commissions.
    closeTo(paper.trades[0]?.pnl ?? 0, -210, 9);
    closeTo(paper.cash, 9_790, 9);
    closeTo(paper.curve.at(-1)?.equity ?? 0, 9_790, 9);
  });

  it("keeps the value of a holding, and its stop, through a stock split", () => {
    const before = run(started([buy()]), daily([50, 50]), 2);
    // Two for one: the whole history is halved.
    const after = run(before, daily([25, 25, 25, 26, 27]));
    equal(after.holdings.map((h) => [h.shares, h.entryPrice, h.stop]), [[20, 25, 20]]);
    equal(after.curve.map((p) => p.equity), [10_000, 10_000, 10_000, 10_020, 10_040]);
  });

  it("rescales an index's past when its fund splits", () => {
    const before = run(started([]), [], 3);
    const halved = { market: market.map((b) => ({ ...b, close: b.close / 2 })), growth };
    const paper = advancePaper(before, new Map(), halved, free);
    closeTo(paperReport(paper).market.returnPct, 4, 9);
  });
});

function view(companies: Array<Partial<CompanyView> & { symbol: string }>): TrendView {
  return {
    themes: [],
    companies: companies.map((c) => ({
      label: "buy", theme: "memory", facts: facts({ symbol: c.symbol }), price: price(), score: { total: 80, unchecked: 0, parts: [] }, signal: { buy: true, exits: [] }, reviewCounts: false, ...c,
    }) as CompanyView),
  };
}
const scan = (regime: "healthy" | "defensive" = "healthy"): TrendScan => ({ market: { regime } }) as TrendScan;

describe("placeOrders", () => {
  const score = (total: number) => ({ total, unchecked: 0, claudeCanAdd: 0, parts: [] });
  it("takes the best scores first, within the limit per theme", () => {
    const paper = placeOrders(started([]), view(["A", "B", "C", "D"].map((symbol, i) => ({ symbol, score: score(70 + i) }))), scan(), free, PLACED);
    equal(paper.orders.map((o) => o.symbol), ["D", "C", "B"]);
    equal(paper.orders.map((o) => (o.side === "buy" ? [o.shares, o.stop, o.maxEntry] : null))[0], [9, 102, 111]);
  });

  it("stops at the total risk and position limits", () => {
    const tight: AppConfig = { ...free, trends: { ...free.trends, maxPortfolioHeatPct: 1, maxPerTheme: 10 } };
    // $100 of risk in all, $9 a share: 9 shares of the first use $81, two more fit.
    const paper = placeOrders(started([]), view(["A", "B", "C"].map((symbol) => ({ symbol }))), scan(), tight, PLACED);
    equal(paper.orders.map((o) => (o.side === "buy" ? o.shares : 0)), [9, 2]);
    const one: AppConfig = { ...free, trends: { ...free.trends, maxOpenPositions: 1 } };
    equal(placeOrders(started([]), view([{ symbol: "A" }, { symbol: "B" }]), scan(), one, PLACED).orders.length, 1);
  });

  it("sells what an exit rule names and replaces older waiting orders", () => {
    const held = run(started([buy()]), daily([50, 50]), 2);
    const paper = placeOrders({ ...held, orders: [buy({ symbol: "OLD" })] }, view([{ symbol: "MU", signal: { buy: false, exits: ["It closed below its 200-day average"] } }]), scan(), free, PLACED);
    equal(paper.orders.map((o) => [o.side, o.symbol]), [["sell", "MU"]]);
    equal(placeOrders(held, view([{ symbol: "MU" }]), scan(), free, PLACED).orders, []);
  });
});

describe("label follow-up", () => {
  it("measures a label from the first close after it was seen, against both indexes", () => {
    const n = 80;
    const index = daily(Array.from({ length: n }, () => 100));
    const growthIndex = daily(Array.from({ length: n }, (_, i) => 100 + i));
    const stock = daily(Array.from({ length: n }, (_, i) => (i === 0 ? 10 : i < 22 ? 100 : 110)));
    const seen = observeLabels(startPaper(10_000, { market: index.slice(0, 1), growth: growthIndex.slice(0, 1) }, PLACED), view([{ symbol: "GROW" }]), PLACED);
    const paper = advancePaper(seen, new Map([["NASDAQ:GROW", stock]]), { market: index, growth: growthIndex }, free);
    // From session 1 (not 0) to 22 and 64; the six-month result is not due yet.
    const o = paper.observations[0];
    closeTo(o?.vsMarket[0] ?? 0, 10, 9);
    closeTo(o?.vsGrowth[0] ?? 0, 10 - (122 / 101 - 1) * 100, 9);
    closeTo(o?.vsMarket[1] ?? 0, 10, 9);
    equal(o?.vsMarket[2], null);
    const labels = paperReport(paper).labels;
    equal(labels.map((l) => [l.label, l.followed, l.results.map((r) => r.finished)]), [["buy", 1, [1, 1, 0]], ["wait", 0, [0, 0, 0]], ["pass", 0, [0, 0, 0]]]);
  });

  it("follows the same label once per quarter, a new one at once, and skips what cannot be judged", () => {
    const at = (paper: TrendPaper, c: Partial<CompanyView>, now: number): TrendPaper => observeLabels(paper, view([{ symbol: "GROW", ...c }]), now);
    const wait = { label: "wait" as const, signal: { buy: false, exits: [] } };
    let paper = at(started([]), {}, PLACED);
    paper = at(paper, wait, PLACED + DAY);
    paper = at(paper, {}, PLACED + 2 * DAY);
    equal(paper.observations.map((o) => o.label), ["buy", "wait"]);
    equal(at(paper, {}, PLACED + 91 * DAY).observations.length, 3);
    equal(at(started([]), { price: null }, PLACED).observations, []);
    // Held by the owner and still a Buy for anyone else.
    equal(at(started([]), { label: "hold" }, PLACED).observations.map((o) => o.label), ["buy"]);
    equal(at(started([]), { label: "sell", signal: { buy: false, exits: ["x"] } }, PLACED).observations, []);
  });
});
