/**
 * Daily-bar fill simulation, shared by the paper-trading journal and the backtest.
 *
 * With only open/high/low/close there is no way to know the order in which prices
 * printed inside a bar, so every ambiguity is resolved against us:
 *   - Entry is at the NEXT session's open, never the signal bar's close.
 *   - A gap through the stop exits at the open, which is worse than the stop.
 *   - A bar that touches both stop and target is assumed to hit the stop first.
 *   - Slippage is charged on both sides and commission on both orders.
 *   - Overnight financing, when configured, is charged for every calendar night.
 */

import type { CostConfig } from "../config.ts";
import type { Bar } from "./indicators.ts";

export type ExitReason = "stop" | "gap-stop" | "target" | "gap-target" | "time";

export interface EntryPlan {
  stop: number;
  target: number;
  /** Highest acceptable fill; a gap above it cancels the entry. */
  maxEntry: number;
}

export type EntryOutcome =
  | { filled: true; price: number }
  | { filled: false; reason: string };

/** Decides whether a planned entry fills at `bar`'s open. */
export function simulateEntry(bar: Bar, plan: EntryPlan): EntryOutcome {
  if (bar.open > plan.maxEntry) {
    return { filled: false, reason: `opened at ${bar.open.toFixed(2)}, above the ${plan.maxEntry.toFixed(2)} limit` };
  }
  if (bar.open <= plan.stop) {
    return { filled: false, reason: `opened at ${bar.open.toFixed(2)}, at or below the stop` };
  }
  return { filled: true, price: bar.open };
}

export interface ExitOutcome {
  price: number;
  reason: ExitReason;
}

/**
 * Checks one bar against an open long position's stop and target.
 * `isEntryBar` is true on the bar the position was filled at the open: the open
 * gap checks are skipped there because the fill itself happened at that open.
 */
export function simulateExit(bar: Bar, stop: number, target: number, isEntryBar: boolean): ExitOutcome | null {
  if (!isEntryBar) {
    if (bar.open <= stop) return { price: bar.open, reason: "gap-stop" };
    if (bar.open >= target) return { price: bar.open, reason: "gap-target" };
  }
  if (bar.low <= stop) return { price: stop, reason: "stop" };
  if (bar.high >= target) return { price: target, reason: "target" };
  return null;
}

/** Commission for one order of `shares`. */
export function commission(shares: number, costs: CostConfig): number {
  if (shares <= 0) return 0;
  return Math.max(costs.minCommission, shares * costs.commissionPerShare);
}

const DAY = 86_400_000;

/** Calendar nights between two bar times; rounding absorbs daylight-saving shifts. */
export function nightsHeld(entryTime: number, exitTime: number): number {
  return Math.max(0, Math.round((exitTime - entryTime) / DAY));
}

/**
 * Financing on a long position: the yearly rate on its value at entry, for each
 * night held, on the 360-day year brokers use for interest-based swaps.
 */
export function financingCost(notional: number, nights: number, costs: CostConfig): number {
  return notional * (costs.financingPctPerYear / 100) * (nights / 360);
}

export interface RoundTrip {
  entryFill: number;
  exitFill: number;
  grossPnl: number;
  /** Overnight financing, included in `costs`. */
  financing: number;
  costs: number;
  netPnl: number;
  /** Net profit in units of the risk taken at entry: shares * (entryFill - stop). */
  r: number;
}

/**
 * Settles a long round trip. Slippage moves the buy up and the sell down; the R
 * multiple is measured against the risk that was actually on after the fill.
 */
export function settleLong(
  shares: number,
  entryPrice: number,
  exitPrice: number,
  stop: number,
  costs: CostConfig,
  nights = 0,
): RoundTrip {
  if (!Number.isInteger(shares) || shares <= 0) throw new Error(`settleLong: shares must be a positive integer, got ${shares}`);
  const slip = costs.slippagePct / 100;
  const entryFill = entryPrice * (1 + slip);
  const exitFill = exitPrice * (1 - slip);
  if (entryFill <= stop) throw new Error(`settleLong: entry fill ${entryFill} is not above the stop ${stop}`);
  const grossPnl = shares * (exitFill - entryFill);
  const financing = financingCost(shares * entryFill, nights, costs);
  const totalCosts = commission(shares, costs) * 2 + financing;
  const netPnl = grossPnl - totalCosts;
  const initialRisk = shares * (entryFill - stop);
  return { entryFill, exitFill, grossPnl, financing, costs: totalCosts, netPnl, r: netPnl / initialRisk };
}
