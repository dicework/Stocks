import { describe, it } from "node:test";

import { type ClaudePaperConfig, DEFAULT_CONFIG } from "../config.ts";
import { closeTo, equal, throwsMatching } from "../core/testing.ts";
import { type AssetMarket, buyForClaude, checkClaudePaper, claudeEquity, type ClaudeHolding, type ClaudePaper, claudeResult, type DayBar, notePoint, openClaudePaper, openRiskPct, type Quote, sellForClaude } from "./claude-paper.ts";

const DAY = 86_400_000;
const START = Date.UTC(2027, 0, 20, 15);
const RULES: ClaudePaperConfig = { ...DEFAULT_CONFIG.claudePaper, stockLot: 1, coinCostPct: 0, bitcoinCostPct: 0 };
const FREE = { commissionPerShare: 0, minCommission: 0, slippagePct: 0, financingPctPerYear: 0 };
const dayAt = (n: number): string => new Date(START + n * DAY).toISOString().slice(0, 10);

/** One finished day; n counts from the day of the start, so days before it are negative. */
const bar = (n: number, close: number, over: Partial<DayBar> = {}): DayBar => ({ time: START + n * DAY, day: dayAt(n), open: close, high: close + 1, low: close - 1, close, volume: 1e7, ...over });
/** Forty quiet days at 100 with a range of 2 a day, so the average range is 2. */
const quiet = Array.from({ length: 40 }, (_, i) => bar(i - 40, 100));
const quote = (n: number, price: number, over: Partial<Quote> = {}): Quote => ({ name: "A Inc.", price, day: dayAt(n), open: price, low: price, trading: true, ...over });
const market = (q: Quote, extra: DayBar[] = []): AssetMarket => ({ quote: q, bars: [...quiet, ...extra] });
const why = { why: "A reason long enough to be read later", plan: "A plan long enough to be read later", sources: ["https://example.com"] };

const fresh = (over: Partial<ClaudePaper> = {}): ClaudePaper => ({ ...openClaudePaper({ spy: 700, btc: 50_000 }, RULES, START), ...over });
const buy = (paper: ClaudePaper, m = market(quote(0, 100, { low: 99 })), { factor = 1, rules = RULES, costs = FREE, symbol = "NASDAQ:A", now = START } = {}): ClaudePaper =>
  buyForClaude(paper, { symbol, ...why }, m, factor, rules, costs, now);
const check = (paper: ClaudePaper, m: AssetMarket, n = 1, costs = FREE): ReturnType<typeof checkClaudePaper> => checkClaudePaper(paper, new Map([["NASDAQ:A", m]]), RULES, costs, START + n * DAY);
const only = (paper: ClaudePaper): ClaudeHolding => paper.holdings[0] as ClaudeHolding;

describe("buyForClaude", () => {
  it("works out the stop and the number of shares, not Claude", () => {
    const wide = { ...RULES, maxHoldingPct: 100 };
    const h = only(buy(fresh(), undefined, { rules: wide }));
    // The stop is 2.5 average ranges of 2 below 100; losing 5 a share, 1% of 10,000 is 20 shares.
    closeTo(h.stop, 95, 6);
    equal([h.shares, h.limitedBy], [20, "risk"]);
    // A weak market halves the risk, so 10 shares.
    equal(only(buy(fresh(), undefined, { rules: wide, factor: 0.5 })).shares, 10);
  });

  it("buys a part of a share when a whole one would risk too much", () => {
    const dear = market(quote(0, 100, { low: 99 }));
    // Half a percent of 700 is 3.50 at risk; at 5 a share that is 0.7 of one.
    const rules = { ...RULES, maxHoldingPct: 100 };
    closeTo(only(buy(fresh({ cash: 700 }), dear, { rules: { ...rules, stockLot: 0.01 }, factor: 0.5 })).shares, 0.7, 6);
    throwsMatching(() => buy(fresh({ cash: 700 }), dear, { rules, factor: 0.5 }), /less than one lot/);
  });

  it("never puts more than the limit into one holding", () => {
    const h = only(buy(fresh(), undefined, { rules: { ...RULES, maxHoldingPct: 15 } }));
    equal([h.shares, h.limitedBy], [15, "position"]);
  });

  it("pays slippage and commission, and the money adds up", () => {
    const paper = buy(fresh(), undefined, { costs: { ...FREE, slippagePct: 1, minCommission: 2 } });
    const h = only(paper);
    closeTo(h.entryPrice, 101);
    closeTo(h.paid, h.shares * 101 + 2);
    closeTo(paper.cash, 10_000 - h.paid);
  });

  it("cannot spend more cash than there is", () => {
    const costs = { ...FREE, minCommission: 5 };
    // Limits so wide that only the cash is left to stop it.
    const rules = { ...RULES, maxHoldingPct: 100, riskPerTradePct: 100, maxOpenRiskPct: 100 };
    const poor = buy(fresh({ cash: 504 }), undefined, { costs, rules });
    equal(only(poor).shares, 4);
    equal(poor.cash, 99);
    throwsMatching(() => buy(fresh({ cash: 104 }), undefined, { costs, rules }), /less than one lot/);
  });

  it("refuses what it must not buy", () => {
    throwsMatching(() => buy(fresh(), market(quote(0, 100, { trading: false }))), /closed/);
    throwsMatching(() => buy(buy(fresh())), /already held/);
    throwsMatching(() => buy(fresh(), undefined, { now: START + 31 * DAY }), /month is over/);
    throwsMatching(() => buy(buy(fresh()), undefined, { symbol: "NASDAQ:B", rules: { ...RULES, maxHoldings: 1 } }), /already 1 holdings/);
    throwsMatching(() => buy(fresh(), { quote: quote(0, 100), bars: quiet.slice(-5) }), /too few/);
    throwsMatching(() => buyForClaude(fresh(), { symbol: "NASDAQ:A", ...why, why: "up" }, market(quote(0, 100)), 1, RULES, FREE, START), /why is missing/);
    throwsMatching(() => buyForClaude(fresh(), { symbol: "NASDAQ:A", ...why, sources: [] }, market(quote(0, 100)), 1, RULES, FREE, START), /source/);
  });

  it("stops buying when the stops together would lose too much", () => {
    const rules = { ...RULES, maxHoldingPct: 100, maxOpenRiskPct: 1.5 };
    const two = buy(buy(fresh(), undefined, { rules }), undefined, { rules, symbol: "NASDAQ:B" });
    equal(two.holdings.map((h) => h.shares), [20, 10]);
    closeTo(openRiskPct(two), 1.5, 6);
    throwsMatching(() => buy(two, undefined, { rules, symbol: "NASDAQ:C" }), /heat/);
  });

  it("keeps all coins together under their own limit", () => {
    const rules = { ...RULES, maxHoldingPct: 15, maxCoinsPct: 20 };
    const paper = buy(buy(fresh(), undefined, { rules, symbol: "COIN:ETH" }), undefined, { rules, symbol: "COIN:SOL" });
    closeTo(paper.holdings.reduce((sum, h) => sum + h.shares * h.price, 0), 2000, 1);
  });
});

describe("checkClaudePaper", () => {
  const held = buy(fresh());

  it("sells at the stop, or at the open when the price opened below it", () => {
    const touched = check(held, market(quote(2, 97), [bar(0, 100), bar(1, 97, { open: 99, low: 94 })]), 2);
    closeTo(touched.paper.trades[0]?.exitPrice, 95, 6);
    equal([touched.paper.trades[0]?.exitDay, touched.paper.trades[0]?.by, touched.paper.holdings.length], [dayAt(1), "stop", 0]);
    closeTo(touched.paper.cash, 10_000 - 5 * only(held).shares, 6);
    const gapped = check(held, market(quote(2, 97), [bar(0, 100), bar(1, 92, { open: 90, low: 89 })]), 2);
    equal(gapped.paper.trades[0]?.exitPrice, 90);
  });

  it("does not count a low from before the purchase", () => {
    // Bought at 100 after a dip to 94 the same day: the day's low is not a new one.
    const late = buy(fresh(), market(quote(0, 100, { low: 94 })));
    equal(check(late, market(quote(1, 100), [bar(0, 100, { low: 94 })])).paper.trades.length, 0);
    equal(check(late, market(quote(1, 100), [bar(0, 100, { low: 93 })])).paper.trades.length, 1);
    // The same low, but the day ended below the stop: it was crossed after the purchase.
    closeTo(check(late, market(quote(1, 96), [bar(0, 94.5, { low: 94 })])).paper.trades[0]?.exitPrice, 95, 6);
  });

  it("sees a stop reached in a session that is still running", () => {
    closeTo(check(held, market(quote(1, 96, { open: 98, low: 94 }), [bar(0, 100)])).paper.trades[0]?.exitPrice, 95, 6);
  });

  it("lets the stop follow the highest close up, and never down", () => {
    const up = check(held, market(quote(2, 110), [bar(0, 100), bar(1, 110, { low: 100 })]), 2);
    const raised = only(up.paper);
    equal([raised.highClose, raised.stop > 95, raised.stop < 110, up.events.length], [110, true, true, 1]);
    const down = check(up.paper, market(quote(3, 108, { low: 107 }), [bar(0, 100), bar(1, 110, { low: 100 }), bar(2, 108)]), 3);
    equal(only(down.paper).stop >= raised.stop, true);
  });

  it("sells at today's price, not at the stop, when the raised stop is already above it", () => {
    const m = market(quote(2, 101, { open: 104, low: 100.5 }), [bar(0, 100), bar(1, 130, { open: 129, low: 129, high: 131 })]);
    const { paper } = check(held, m, 2);
    equal([paper.trades[0]?.exitPrice, paper.holdings.length], [101, 0]);
    // With the market closed it waits, and the next open decides.
    const closed = check(held, { ...m, quote: { ...m.quote, trading: false } }, 2).paper;
    equal(closed.holdings.length, 1);
    const next = check(closed, market(quote(3, 99, { open: 98, low: 97 }), [bar(0, 100), bar(1, 130, { open: 129, low: 129, high: 131 }), bar(2, 101, { open: 104, low: 100.5 })]), 3);
    equal(next.paper.trades[0]?.exitPrice, 98);
  });

  it("carries a share split over without changing the value", () => {
    const halved = (b: DayBar): DayBar => ({ ...b, open: b.open / 2, high: b.high / 2, low: b.low / 2, close: b.close / 2 });
    const { paper } = check(held, { quote: quote(1, 50, { low: 49.5 }), bars: [...quiet, bar(0, 100)].map(halved) });
    equal([only(paper).shares, paper.trades.length], [only(held).shares * 2, 0]);
    closeTo(only(paper).stop, 47.5, 6);
    closeTo(claudeEquity(paper), 10_000, 6);
  });

  it("says so when a price is missing, and keeps the holding", () => {
    const { paper, events } = checkClaudePaper(held, new Map(), RULES, FREE, START + DAY);
    equal([paper.holdings.length, events.length], [1, 1]);
  });
});

describe("the result", () => {
  it("counts costs both ways and compares with the S&P 500 and Bitcoin", () => {
    const costs = { ...FREE, minCommission: 1 };
    const bought = buy(fresh(), undefined, { costs });
    const { shares } = only(bought);
    const sold = sellForClaude(bought, "NASDAQ:A", "The reason to own it is gone now", market(quote(1, 110)), RULES, costs, START + DAY);
    closeTo(sold.trades[0]?.profit, shares * 10 - 2, 6);
    const r = claudeResult(notePoint(sold, { spy: 707, btc: 45_000 }, START + DAY));
    closeTo(r.equity, 10_000 + shares * 10 - 2, 6);
    closeTo(r.spyPct, 1, 6);
    closeTo(r.btcPct, -10, 6);
    equal([r.won, r.lost], [1, 0]);
    throwsMatching(() => sellForClaude(sold, "NASDAQ:A", "The reason to own it is gone now", market(quote(1, 110)), RULES, costs, START), /not held/);
  });

  it("keeps one value a day and never replaces the start", () => {
    let paper = notePoint(fresh(), { spy: 1, btc: 1 }, START + 60_000);
    paper = notePoint({ ...paper, cash: 9000 }, { spy: 2, btc: 2 }, START + DAY);
    paper = notePoint({ ...paper, cash: 9500 }, { spy: 3, btc: 3 }, START + DAY + 60_000);
    equal(paper.points.map((p) => [p.day, p.spy, p.equity]), [[dayAt(0), 700, 10_000], [dayAt(0), 1, 10_000], [dayAt(1), 3, 9500]]);
    closeTo(claudeResult(paper).deepestFallPct, -5, 6);
  });
});
