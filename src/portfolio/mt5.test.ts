import { describe, it } from "node:test";

import { type AppConfig, DEFAULT_CONFIG } from "../config.ts";
import { closeTo, equal, throwsMatching } from "../core/testing.ts";
import type { Mt5Position, Mt5Snapshot } from "../data/mt5.ts";
import type { Fundamentals } from "../data/types.ts";
import { brokerIndex } from "../engine/broker.ts";
import { accountView, alertsFor, type Holding, identifyHoldings, mt5PortfolioState, sessionsBetween, type StockContext } from "./mt5.ts";

const DAY = 86_400_000;
// Wednesday 2026-09-23, 14:00 in New York.
const NOW = Date.UTC(2026, 8, 23, 18, 0);
const config: AppConfig = { ...DEFAULT_CONFIG, risk: { ...DEFAULT_CONFIG.risk, riskPerTradePct: 1, maxStopPct: 12 } };

function position(overrides: Partial<Mt5Position> = {}): Mt5Position {
  return {
    ticket: 1,
    symbol: "NVIDIA",
    isin: "US67066G1040",
    description: "NVIDIA CORP",
    path: "Stocks\\US\\NVIDIA",
    side: "buy",
    volume: 5,
    priceOpen: 100,
    priceCurrent: 104,
    sl: 95,
    tp: 115,
    swap: -0.5,
    profit: 20,
    openTime: NOW - 2 * DAY,
    magic: 0,
    comment: "",
    riskToStop: 45,
    riskAtEntry: 25,
    value: 520,
    ...overrides,
  };
}

function snapshot(positions: Mt5Position[], overrides: Partial<Mt5Snapshot["account"]> = {}, usdPerUnit: number | null = 1.2): Mt5Snapshot {
  return {
    time: NOW,
    terminal: { connected: true, algoTrading: false },
    account: {
      login: 12_345_678,
      server: "Broker-Demo",
      company: "Broker Ltd",
      mode: "demo",
      currency: "EUR",
      balance: 1000,
      equity: 1010,
      margin: 0,
      freeMargin: 1000,
      marginLevel: null,
      leverage: 500,
      tradeAllowed: true,
      ...overrides,
    },
    usdPerUnit,
    fxSymbol: "EURUSD",
    positions,
    orders: [],
  };
}

const nvda = { symbol: "NVDA", isin: "US67066G1040", name: "NVIDIA Corporation", industry: "Semiconductors", sector: "Electronic Technology" } as Fundamentals;
const fx = position({
  ticket: 2, symbol: "AUDUSD", isin: null, description: "Australian Dollar", path: "Forex", side: "sell", volume: 0.01,
  priceOpen: 0.711, priceCurrent: 0.708, sl: 0.72, tp: 0.7, riskAtEntry: 3, riskToStop: 5, value: 600,
});
const index = brokerIndex({ time: 0, server: "Broker-Demo", company: "Broker Ltd", symbols: [] });

describe("identifyHoldings", () => {
  it("matches shares to stocks by ISIN and keeps other instruments apart", () => {
    const [share, other] = identifyHoldings(snapshot([position(), fx]), [nvda], index);
    equal(share?.stock?.symbol, "NVDA");
    equal(share?.isShare, true);
    equal(other?.stock, null);
    equal(other?.isShare, false);
  });
});

describe("mt5PortfolioState", () => {
  it("sizes in dollars from the lower of balance and equity", () => {
    const holdings = identifyHoldings(snapshot([position(), fx]), [nvda], index);
    const s = mt5PortfolioState(snapshot([position(), fx]), holdings, config);
    // min(1000, 1010) EUR at 1.2 USD.
    closeTo(s.equity, 1200, 12);
    // Risk at entry 25 + 3 EUR = 33.6 USD, of 1200.
    closeTo(s.currentHeatPct, (28 * 1.2 / 1200) * 100, 12);
    closeTo(s.openNotional, (520 + 600) * 1.2, 12);
    // Only the share counts toward the position limits.
    equal(s.openPositions, 1);
    equal([...s.heldSymbols], ["NVDA"]);
    equal(s.industryCounts.get("Semiconductors"), 1);
    // The broker's free margin, 1000 EUR, in dollars.
    closeTo(s.freeMarginUsd ?? 0, 1200, 12);
  });

  it("does not let open gains enlarge new trades, but lets open losses shrink them", () => {
    const up = snapshot([position()], { balance: 1000, equity: 1300 });
    const down = snapshot([position()], { balance: 1000, equity: 800 });
    closeTo(mt5PortfolioState(up, identifyHoldings(up, [nvda], index), config).equity, 1200, 12);
    closeTo(mt5PortfolioState(down, identifyHoldings(down, [nvda], index), config).equity, 960, 12);
  });

  it("counts a position without a stop at the widest stop the rules allow", () => {
    const naked = snapshot([position({ sl: null, riskAtEntry: null, riskToStop: null })]);
    const s = mt5PortfolioState(naked, identifyHoldings(naked, [nvda], index), config);
    // 12% of a 520 EUR position.
    closeTo(s.currentHeatPct, ((520 * 0.12 * 1.2) / 1200) * 100, 12);
  });

  it("refuses to size without a dollar rate or a value it can measure", () => {
    const noRate = snapshot([position()], {}, null);
    throwsMatching(() => mt5PortfolioState(noRate, identifyHoldings(noRate, [nvda], index), config), /EUR to dollars/);
    const unvalued = snapshot([position({ value: null })]);
    throwsMatching(() => mt5PortfolioState(unvalued, identifyHoldings(unvalued, [nvda], index), config), /did not value/);
  });
});

describe("sessionsBetween", () => {
  it("counts weekdays on the New York calendar, both ends included", () => {
    // Friday 2026-09-18 to Wednesday 2026-09-23: Fri, Mon, Tue, Wed.
    equal(sessionsBetween(Date.UTC(2026, 8, 18, 15), NOW), 4);
    equal(sessionsBetween(NOW, NOW), 1);
  });
});

describe("alertsFor", () => {
  const context: StockContext = { asOfDate: "2026-09-22", close: 104, smaMid: 96, smaMidPeriod: 50, atr: 4, earningsDate: null, newsFlags: [] };
  const holding = (p: Mt5Position, stock: Fundamentals | null = nvda): Holding => ({ position: p, stock, isShare: p.isin !== null });
  const texts = (h: Holding, ctx: StockContext | null, riskPct = 1): string[] => alertsFor(h, ctx, riskPct, config, NOW).map((a) => `${a.level}: ${a.text}`);

  it("is quiet for a healthy position", () => {
    equal(texts(holding(position()), context), []);
  });

  it("flags a missing stop as the most serious problem", () => {
    equal(texts(holding(position({ sl: null })), context)[0], "danger: No stop loss: the loss on this position is not limited");
  });

  it("warns when the price nears the stop or has gone through it", () => {
    // Half an ATR of 4 is 2; the price is 1.5 above the stop.
    equal(texts(holding(position({ priceCurrent: 96.5 })), { ...context, close: 96.5 })[0], "warn: Close to the stop: 1.6% away");
    equal(texts(holding(position({ priceCurrent: 94 })), context)[0], "danger: Price is through the stop; the broker should be closing it");
  });

  it("uses 1% of the price as the nearness test when the scan has no range", () => {
    equal(texts(holding(position({ priceCurrent: 95.5 }), null), null)[0], "warn: Close to the stop: 0.5% away");
  });

  it("notes the target, an oversized position and the time limit", () => {
    equal(texts(holding(position({ priceCurrent: 114 })), { ...context, close: 114 }), ["info: Close to the target: 0.9% away"]);
    equal(texts(holding(position()), context, 1.5), ["warn: Opened with 1.5% of the account at risk; the plan allows 1%"]);
    const old = texts(holding(position({ openTime: NOW - 40 * DAY })), context);
    equal(old.some((t) => t.startsWith(`warn: Held about`) && t.endsWith(`time limit is ${config.journal.maxHoldingDays}`)), true);
  });

  it("raises the scan's chart and news facts for a held stock", () => {
    const t = texts(holding(position()), { ...context, close: 95.5, smaMid: 96, earningsDate: NOW + 3 * DAY, newsFlags: ["a share sale, which adds supply"] });
    equal(t.includes("warn: Closed below its 50-day average on 2026-09-22: the uptrend is in question"), true);
    equal(t.includes("warn: Earnings in 3 days (2026-09-26)"), true);
    equal(t.includes("warn: Recent news reports a share sale, which adds supply"), true);
  });

  it("says when a held share is not in today's scan, and skips share checks for other instruments", () => {
    equal(texts(holding(position(), null), null), ["info: Not in today's scan, so no chart or news checks for it"]);
    equal(texts(holding(fx, null), null), []);
    // Without a measured range there is no fair "close" for a currency, but a crossed stop still shows.
    equal(texts(holding({ ...fx, sl: 0.709 }, null), null), []);
    equal(texts(holding({ ...fx, sl: 0.707 }, null), null), ["danger: Price is through the stop; the broker should be closing it"]);
  });
});

describe("accountView", () => {
  it("shows only the end of the login and measures results in R", () => {
    const snap = snapshot([position()]);
    const view = accountView(snap, identifyHoldings(snap, [nvda], index), () => null, config, NOW);
    equal(view.login, "***678");
    closeTo(view.sizingEquityUsd ?? 0, 1200, 12);
    const p = view.positions[0];
    equal(p?.ticker, "NVDA");
    // Result includes financing: (20 - 0.5) / 25.
    closeTo(p?.r ?? 0, 19.5 / 25, 12);
    closeTo(p?.riskAtEntryPct ?? 0, 2.5, 12);
  });
});
