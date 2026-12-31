import { describe, it } from "node:test";

import { closeTo, equal, isNull } from "../core/testing.ts";
import { emptyPortfolio, type RealPosition } from "../portfolio/portfolio.ts";
import type { ClaudeHolding, ClaudePaper } from "./claude-paper.ts";
import { emptyCryptoPaper } from "./crypto-paper.ts";
import { emptyGoldPaper, type GoldPick } from "./gold-paper.ts";
import { type Held, type HeldRecords, heldNow } from "./held.ts";
import { emptyJournal, type Journal, type PaperPosition } from "./journal.ts";
import type { PaperHolding, TrendPaper } from "./trend-paper.ts";

/** 14:30 UTC, when the New York session opens in winter. */
const open = (month: number, day: number): number => Date.UTC(2027, month - 1, day, 14, 30);

const none: HeldRecords = { mine: [], claude: null, trends: null, gold: null, journals: [], crypto: null, stockNames: new Map(), coinNames: new Map() };
const held = (over: Partial<HeldRecords>): Held => heldNow({ ...none, ...over });

const real = (over: Partial<RealPosition> = {}): RealPosition => ({ id: "1", symbol: "R", providerSymbol: "NYSE:R", industry: null, sector: null, shares: 2, entryPrice: 10, entryDate: "2027-01-05", stop: 9, target: null, status: "open", exitPrice: null, exitDate: null, markPrice: null, markTime: null, ...over });
const trade = (over: Partial<PaperPosition> = {}): PaperPosition => ({
  id: "J", symbol: "J", providerSymbol: "NYSE:J", industry: null, sector: null, signalTime: open(1, 4), plannedEntry: 50, maxEntry: 51, stop: 45, target: 60, shares: 3, status: "pending",
  entryTime: null, entryPrice: null, exitTime: null, exitPrice: null, exitReason: null, barsHeld: 0, netPnl: null, r: null, cancelReason: null, markPrice: null, markTime: null,
  context: { scanDate: "2027-01-04", score: 70, setup: "breakout", jevNews: null, deepVerdict: null, deepConviction: null }, ...over,
});
const journal = (...positions: PaperPosition[]): Journal => ({ ...emptyJournal(10_000), positions });
const trendHolding: PaperHolding = { symbol: "T", providerSymbol: "NYSE:T", theme: null, shares: 4, entryPrice: 80, entryTime: open(1, 6), stop: 70, score: 75, reviewed: true, close: 100 };
const trends: TrendPaper = { version: 1, startingEquity: 10_000, startedAt: 0, cash: 0, orders: [], holdings: [trendHolding], trades: [], curve: [{ time: open(1, 7), equity: 1, market: 1, growth: 1 }], observations: [] };
const claudeHolding = (over: Partial<ClaudeHolding>): ClaudeHolding => ({
  symbol: "NASDAQ:C", name: "C Inc.", kind: "stock", shares: 0.5, entryPrice: 200, entryAt: open(1, 5), entryDay: "2027-01-05", paid: 101, firstStop: 1, stop: 1, highClose: 1, price: 190, pricedAt: open(1, 8),
  seen: { day: "", low: 0 }, reference: { time: 0, close: 0 }, limitedBy: "risk", why: "", plan: "", sources: [], ...over,
});
const claude = (...holdings: ClaudeHolding[]): ClaudePaper => ({ version: 1, startedAt: 0, endsAt: 0, startingCash: 0, cash: 0, holdings, trades: [], points: [] });
const pick = (over: Partial<GoldPick> = {}): GoldPick => ({ symbol: "G", providerSymbol: "NYSE:G", name: "G Inc.", sector: "", industry: "", score: 1, stake: 500, shares: 10, entryPrice: 49.9, entryTime: open(1, 4), close: 40, closeTime: open(1, 7), indexShares: 1, indexClose: 1, exit: null, ...over });

describe("heldNow", () => {
  it("never puts simulated purchases among the owner's own", () => {
    const h = held({ mine: [{ account: "Trends", portfolio: { ...emptyPortfolio(1), positions: [real()] } }], claude: claude(claudeHolding({})), trends, gold: { ...emptyGoldPaper(0), picks: [pick()] }, journals: [{ account: "Momentum", journal: journal(trade({ status: "open", entryTime: open(1, 5), entryPrice: 50 })) }] });
    equal(h.mine.map((l) => l.symbol), ["R"]);
    equal(h.paper.map((l) => l.symbol), ["T", "C", "J", "G"]);
  });

  it("leaves out what was sold or cancelled", () => {
    const gone = held({
      mine: [{ account: "Trends", portfolio: { ...emptyPortfolio(1), positions: [real({ status: "closed", exitPrice: 11, exitDate: "2027-01-06" })] } }],
      gold: { ...emptyGoldPaper(0), picks: [pick({ exit: { time: 0, price: 1, reason: "", value: 1, indexValue: 1 } })] },
      journals: [{ account: "Momentum", journal: journal(trade({ status: "closed", entryTime: 1, entryPrice: 1 }), trade({ status: "cancelled" })) }],
    });
    equal(gone, { mine: [], paper: [], waiting: [] });
  });

  it("shows a pick that was not bought yet as waiting, not as held", () => {
    const h = held({
      journals: [{ account: "Momentum", journal: journal(trade()) }],
      trends: { ...trends, holdings: [], orders: [{ side: "buy", symbol: "O", providerSymbol: "NYSE:O", placedAt: open(1, 6), theme: null, shares: 1, maxEntry: 30, stop: 20, score: 80, reviewed: true }, { side: "sell", symbol: "S", providerSymbol: "NYSE:S", placedAt: open(1, 6), reason: "" }] },
      stockNames: new Map([["J", "J Inc."]]),
    });
    equal(h.paper, []);
    equal(h.waiting, [
      { symbol: "O", name: null, account: "Trends", picked: "2027-01-06", upTo: 30 },
      { symbol: "J", name: "J Inc.", account: "Momentum", picked: "2027-01-04", upTo: 51 },
    ]);
  });

  it("works out the change from the price paid, and says nothing before the first price", () => {
    closeTo(held({ trends }).paper[0]?.changePct, 25);
    closeTo(held({ claude: claude(claudeHolding({})) }).paper[0]?.changePct, -5);
    const unpriced = held({ mine: [{ account: "Trends", portfolio: { ...emptyPortfolio(1), positions: [real()] } }] }).mine[0];
    isNull(unpriced?.changePct);
    isNull(unpriced?.pricedOn);
  });

  it("dates a stock by New York and a coin by UTC, and names the day of each price", () => {
    const late = Date.UTC(2027, 0, 9, 2);
    const [stock, coin] = held({ claude: claude(claudeHolding({ pricedAt: late }), claudeHolding({ symbol: "COIN:ETH", name: "Ethereum", kind: "coin", pricedAt: late })) }).paper;
    equal([stock?.symbol, stock?.kind, stock?.pricedOn, coin?.symbol, coin?.kind, coin?.pricedOn], ["C", "stock", "2027-01-08", "ETH", "coin", "2027-01-09"]);
    equal([held({ trends }).paper[0]?.bought, held({ trends }).paper[0]?.pricedOn], ["2027-01-06", "2027-01-07"]);
  });

  it("follows the altcoin record the Crypto side shows, never both", () => {
    const day = 20_820;
    const paper = emptyCryptoPaper(day);
    const position = { symbol: "SOL", units: 1, paid: 0.1, enteredDay: day - 2, entryPrice: 100, stop: null, lastPrice: 110, sell: null, strongerThanBtc: null };
    for (const key of ["alt1", "alt1+switch", "btc1"]) paper.accounts[key] = { day, cash: 0, value: 1, positions: [position], buys: [], trades: [] };
    paper.accounts["alt2+switch"] = { day, cash: 1, value: 1, positions: [], buys: [{ symbol: "ETH", stop: null, strongerThanBtc: null }], trades: [] };
    const on = held({ crypto: { paper, useSwitch: true }, coinNames: new Map([["SOL", "Solana"]]) });
    equal(on.paper.map((l) => [l.account, l.name, l.shares]), [["Bitcoin 1", "Solana", null], ["Altcoin 1", "Solana", null]]);
    equal(on.waiting.map((w) => [w.account, w.symbol, w.upTo]), [["Altcoin 2", "ETH", null]]);
    equal(held({ crypto: { paper, useSwitch: false } }).waiting, []);
  });
});
