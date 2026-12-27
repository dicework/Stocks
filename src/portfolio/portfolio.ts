/**
 * The owner's real positions: only what they confirmed they bought.
 *
 * This, not the paper journal, is what the decisions size against. The paper
 * journal records every idea automatically to measure the system; this records
 * what was actually done, so "already held", the position limits and the open
 * risk all describe the real account.
 *
 * Nothing here trades or closes a position on its own. Prices only raise alerts;
 * a sale is recorded when the owner says it happened.
 */

import type { PortfolioState } from "../engine/decision.ts";

export interface RealPosition {
  id: string;
  symbol: string;
  providerSymbol: string;
  industry: string | null;
  sector: string | null;
  shares: number;
  entryPrice: number;
  /** New York calendar date of the purchase, YYYY-MM-DD. */
  entryDate: string;
  stop: number;
  /** Null on the Trends tab, where a position is held until an exit rule says otherwise. */
  target: number | null;
  status: "open" | "closed";
  exitPrice: number | null;
  exitDate: string | null;
  /** Latest price seen for the symbol and when, for alerts and unrealised results. */
  markPrice: number | null;
  markTime: number | null;
}

export interface Portfolio {
  version: 1;
  startingEquity: number;
  positions: RealPosition[];
}

export interface BuyInput {
  symbol: string;
  providerSymbol: string;
  industry: string | null;
  sector: string | null;
  shares: number;
  entryPrice: number;
  entryDate: string;
  stop: number;
  target: number | null;
}

export function emptyPortfolio(startingEquity: number): Portfolio {
  return { version: 1, startingEquity, positions: [] };
}

function requirePrice(value: number, name: string): void {
  if (!Number.isFinite(value) || value <= 0) throw new Error(`${name} must be a positive price, got ${value}`);
}

function requireDate(value: string, name: string): void {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new Error(`${name} must be a YYYY-MM-DD date, got ${value}`);
}

export function confirmBuy(portfolio: Portfolio, input: BuyInput): Portfolio {
  if (!Number.isInteger(input.shares) || input.shares <= 0) {
    throw new Error(`shares must be a whole number above zero, got ${input.shares}`);
  }
  requirePrice(input.entryPrice, "entry price");
  requirePrice(input.stop, "stop");
  if (input.target !== null) requirePrice(input.target, "target");
  requireDate(input.entryDate, "entry date");
  if (input.stop >= input.entryPrice) throw new Error(`the stop ${input.stop} must be below the entry price ${input.entryPrice}`);
  if (input.target !== null && input.target <= input.entryPrice) throw new Error(`the target ${input.target} must be above the entry price ${input.entryPrice}`);
  if (portfolio.positions.some((p) => p.symbol === input.symbol && p.status === "open")) {
    throw new Error(`${input.symbol} is already an open position; record its sale first`);
  }
  const position: RealPosition = {
    ...input,
    id: `${input.symbol}-${input.entryDate}-${Date.now()}`,
    status: "open",
    exitPrice: null,
    exitDate: null,
    markPrice: null,
    markTime: null,
  };
  return { ...portfolio, positions: [...portfolio.positions, position] };
}

function openPosition(portfolio: Portfolio, id: string): RealPosition {
  const position = portfolio.positions.find((p) => p.id === id);
  if (position === undefined) throw new Error(`no position with id ${id}`);
  if (position.status !== "open") throw new Error(`${position.symbol} is already closed`);
  return position;
}

export function confirmSell(portfolio: Portfolio, id: string, exitPrice: number, exitDate: string): Portfolio {
  requirePrice(exitPrice, "sale price");
  requireDate(exitDate, "sale date");
  const position = openPosition(portfolio, id);
  if (exitDate < position.entryDate) throw new Error(`the sale date ${exitDate} is before the purchase on ${position.entryDate}`);
  return {
    ...portfolio,
    positions: portfolio.positions.map((p) => (p.id === id ? { ...p, status: "closed", exitPrice, exitDate } : p)),
  };
}

/** Deletes an open position recorded by mistake. Closed positions are history and stay. */
export function removeOpenPosition(portfolio: Portfolio, id: string): Portfolio {
  openPosition(portfolio, id);
  return { ...portfolio, positions: portfolio.positions.filter((p) => p.id !== id) };
}

/** Stores the latest price for each symbol that has one. */
export function markPositions(portfolio: Portfolio, prices: ReadonlyMap<string, number>, time: number): Portfolio {
  return {
    ...portfolio,
    positions: portfolio.positions.map((p) => {
      const price = prices.get(p.symbol);
      return p.status === "open" && price !== undefined && Number.isFinite(price) && price > 0
        ? { ...p, markPrice: price, markTime: time }
        : p;
    }),
  };
}

export function realizedPnl(p: RealPosition): number | null {
  return p.status === "closed" && p.exitPrice !== null ? p.shares * (p.exitPrice - p.entryPrice) : null;
}

/** Profit in units of the risk taken at entry. */
export function realizedR(p: RealPosition): number | null {
  const risk = p.entryPrice - p.stop;
  return p.status === "closed" && p.exitPrice !== null && risk > 0 ? (p.exitPrice - p.entryPrice) / risk : null;
}

export function accountEquity(portfolio: Portfolio): number {
  return portfolio.positions.reduce((acc, p) => acc + (realizedPnl(p) ?? 0), portfolio.startingEquity);
}

/** What the decisions size against: the confirmed open positions only. */
export function realPortfolioState(portfolio: Portfolio): PortfolioState {
  const equity = accountEquity(portfolio);
  const open = portfolio.positions.filter((p) => p.status === "open");
  const risk = open.reduce((acc, p) => acc + p.shares * Math.max(0, p.entryPrice - p.stop), 0);
  const count = (key: (p: RealPosition) => string | null): Map<string, number> => {
    const counts = new Map<string, number>();
    for (const p of open) {
      const k = key(p);
      if (k !== null) counts.set(k, (counts.get(k) ?? 0) + 1);
    }
    return counts;
  };
  return {
    equity,
    currentHeatPct: equity > 0 ? (risk / equity) * 100 : 0,
    openPositions: open.length,
    heldSymbols: new Set(open.map((p) => p.symbol)),
    openNotional: open.reduce((acc, p) => acc + p.shares * (p.markPrice ?? p.entryPrice), 0),
    industryCounts: count((p) => p.industry),
    sectorCounts: count((p) => p.sector),
  };
}

export type Alert = "stop" | "target" | null;

/** Whether the latest price has reached the stop or the target. */
export function alertFor(p: RealPosition): Alert {
  if (p.status !== "open" || p.markPrice === null) return null;
  if (p.markPrice <= p.stop) return "stop";
  if (p.target !== null && p.markPrice >= p.target) return "target";
  return null;
}

export interface OpenLine extends RealPosition {
  alert: Alert;
  unrealizedPnl: number | null;
  unrealizedR: number | null;
}

export interface ClosedLine extends RealPosition {
  pnl: number;
  r: number | null;
}

export interface PortfolioReport {
  startingEquity: number;
  equity: number;
  heatPct: number;
  open: OpenLine[];
  closed: ClosedLine[];
}

export function portfolioReport(portfolio: Portfolio): PortfolioReport {
  const state = realPortfolioState(portfolio);
  const open = portfolio.positions
    .filter((p) => p.status === "open")
    .map((p): OpenLine => {
      const risk = p.entryPrice - p.stop;
      const move = p.markPrice === null ? null : p.markPrice - p.entryPrice;
      return {
        ...p,
        alert: alertFor(p),
        unrealizedPnl: move === null ? null : p.shares * move,
        unrealizedR: move === null || risk <= 0 ? null : move / risk,
      };
    });
  const closed = portfolio.positions
    .filter((p) => p.status === "closed")
    .map((p): ClosedLine => ({ ...p, pnl: realizedPnl(p) ?? 0, r: realizedR(p) }))
    .sort((a, b) => (b.exitDate ?? "").localeCompare(a.exitDate ?? ""));
  return { startingEquity: portfolio.startingEquity, equity: state.equity, heatPct: state.currentHeatPct, open, closed };
}
