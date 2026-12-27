import { describe, it } from "node:test";

import { closeTo, equal, isNull, throwsMatching } from "../core/testing.ts";
import {
  accountEquity,
  alertFor,
  type BuyInput,
  confirmBuy,
  confirmSell,
  emptyPortfolio,
  markPositions,
  realizedPnl,
  realizedR,
  realPortfolioState,
  removeOpenPosition,
} from "./portfolio.ts";

const buy = (overrides: Partial<BuyInput> = {}): BuyInput => ({
  symbol: "DINO",
  providerSymbol: "NYSE:DINO",
  industry: "Oil Refining/Marketing",
  sector: "Energy Minerals",
  shares: 8,
  entryPrice: 109.5,
  entryDate: "2026-09-23",
  stop: 100.05,
  target: 127.76,
  ...overrides,
});

const idOf = (p: ReturnType<typeof emptyPortfolio>): string => p.positions[0]?.id ?? "";

describe("confirmBuy", () => {
  it("records the purchase as an open position", () => {
    const p = confirmBuy(emptyPortfolio(10_000), buy());
    equal(p.positions.length, 1);
    equal(p.positions[0]?.status, "open");
    equal(p.positions[0]?.shares, 8);
  });

  it("rejects impossible inputs instead of storing them", () => {
    const empty = emptyPortfolio(10_000);
    throwsMatching(() => confirmBuy(empty, buy({ shares: 0 })), /whole number/);
    throwsMatching(() => confirmBuy(empty, buy({ shares: 2.5 })), /whole number/);
    throwsMatching(() => confirmBuy(empty, buy({ entryPrice: -1 })), /positive price/);
    throwsMatching(() => confirmBuy(empty, buy({ stop: 110 })), /below the entry/);
    throwsMatching(() => confirmBuy(empty, buy({ target: 105 })), /above the entry/);
    throwsMatching(() => confirmBuy(empty, buy({ entryDate: "23/09/2026" })), /YYYY-MM-DD/);
  });

  it("refuses a second open position in the same stock", () => {
    const p = confirmBuy(emptyPortfolio(10_000), buy());
    throwsMatching(() => confirmBuy(p, buy()), /already an open position/);
  });
});

describe("realPortfolioState", () => {
  it("is empty until something is confirmed", () => {
    const state = realPortfolioState(emptyPortfolio(10_000));
    equal(state.openPositions, 0);
    equal(state.heldSymbols.size, 0);
    closeTo(state.currentHeatPct, 0, 12);
  });

  it("counts confirmed positions for risk and the concentration limits", () => {
    const state = realPortfolioState(confirmBuy(emptyPortfolio(10_000), buy()));
    // 8 shares * (109.50 - 100.05) = 75.60 at risk on 10,000.
    closeTo(state.currentHeatPct, 0.756, 10);
    equal(state.heldSymbols.has("DINO"), true);
    equal(state.industryCounts.get("Oil Refining/Marketing"), 1);
    equal(state.sectorCounts.get("Energy Minerals"), 1);
  });
});

describe("confirmSell", () => {
  it("closes the position and books the result into equity", () => {
    const bought = confirmBuy(emptyPortfolio(10_000), buy());
    const sold = confirmSell(bought, idOf(bought), 127.76, "2026-10-02");
    const p = sold.positions[0]!;
    equal(p.status, "closed");
    closeTo(realizedPnl(p), 8 * (127.76 - 109.5), 9);
    closeTo(realizedR(p), (127.76 - 109.5) / (109.5 - 100.05), 9);
    closeTo(accountEquity(sold), 10_000 + 8 * (127.76 - 109.5), 9);
    equal(realPortfolioState(sold).openPositions, 0);
  });

  it("refuses to sell twice or before the purchase date", () => {
    const bought = confirmBuy(emptyPortfolio(10_000), buy());
    throwsMatching(() => confirmSell(bought, idOf(bought), 110, "2026-09-20"), /before the purchase/);
    const sold = confirmSell(bought, idOf(bought), 110, "2026-09-24");
    throwsMatching(() => confirmSell(sold, idOf(sold), 111, "2026-09-25"), /already closed/);
  });
});

describe("removeOpenPosition", () => {
  it("undoes a purchase entered by mistake", () => {
    const bought = confirmBuy(emptyPortfolio(10_000), buy());
    equal(removeOpenPosition(bought, idOf(bought)).positions.length, 0);
  });

  it("keeps closed positions as history", () => {
    const bought = confirmBuy(emptyPortfolio(10_000), buy());
    const sold = confirmSell(bought, idOf(bought), 110, "2026-09-24");
    throwsMatching(() => removeOpenPosition(sold, idOf(sold)), /already closed/);
  });
});

describe("alerts", () => {
  const bought = confirmBuy(emptyPortfolio(10_000), buy());

  it("stays quiet between stop and target", () => {
    isNull(alertFor(markPositions(bought, new Map([["DINO", 112]]), 1).positions[0]!));
  });

  it("flags a price at or below the stop", () => {
    equal(alertFor(markPositions(bought, new Map([["DINO", 99.9]]), 1).positions[0]!), "stop");
  });

  it("flags a price at or above the target", () => {
    equal(alertFor(markPositions(bought, new Map([["DINO", 128]]), 1).positions[0]!), "target");
  });

  it("ignores prices for symbols not held", () => {
    const marked = markPositions(bought, new Map([["NET", 350]]), 1);
    isNull(marked.positions[0]?.markPrice);
  });
});
