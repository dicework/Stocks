/**
 * The paper record as one account with the owner's limits could have held it.
 *
 * The record follows every "buy" idea, and each scan sizes its ideas against the
 * owner's real positions only, so on paper far more trades run at once than the
 * account allows. That is right for measuring the signals, but its dollar result
 * is not something the account could have earned. This replays the same orders,
 * in the order they were placed, through a separate paper account of the size in
 * settings, and keeps an order only when the position, industry, sector, total
 * risk and buying power limits leave room for it whole. Orders are never resized:
 * one that does not fit is skipped.
 *
 * Each order sees only what was known when it was placed, after its signal
 * session closed: positions closed by then have freed their room, profit counts
 * once realised, and an order not yet filled is carried at its limit price.
 */

import type { RiskConfig } from "../config.ts";
import type { PaperPosition } from "./journal.ts";

export type AccountLimit = "positions" | "industry" | "sector" | "heat" | "buying-power";

export type AccountRules = Pick<
  RiskConfig,
  "equity" | "leverage" | "maxOpenPositions" | "maxPositionsPerIndustry" | "maxPositionsPerSector" | "maxPortfolioHeatPct"
>;

export interface SkippedOrder {
  id: string;
  limit: AccountLimit;
  /** Why the account had no room, in plain words. */
  reason: string;
}

export interface AccountView {
  /** The account size in settings. */
  startingEquity: number;
  /** Ids of the orders the account would have placed, in the order it placed them. */
  taken: string[];
  skipped: SkippedOrder[];
  realizedPnl: number;
  closedTrades: number;
  /** Mean R of the closed trades it took; null before the first. */
  meanR: number | null;
  openPositions: number;
  /** Open positions at their latest close, before exit costs. */
  unrealizedPnl: number;
  /** Loss if every open position hit its stop from its fill, in percent of the account now. */
  openRiskPct: number;
}

export interface Cluster {
  kind: "industry" | "sector";
  name: string;
  /** Open positions in the whole record and their risk to the stop, in percent of the account. */
  all: { positions: number; riskPct: number };
  /** The same for the trades the account would have held. */
  account: { positions: number; riskPct: number };
}

/** Float slack for comparing sums of dollars with a limit. */
const EPSILON = 1e-9;

/** Whether an order still held its place in the account once the session at `time` had closed. */
function holdsPlace(p: PaperPosition, time: number): boolean {
  if (p.signalTime === time) return true;
  if (p.status === "cancelled") return false;
  if (p.status === "pending") return true;
  return p.exitTime === null || p.exitTime > time;
}

/** The price a position was carried at after the session at `time`: its fill once filled, its limit before. */
function carriedPrice(p: PaperPosition, time: number): number {
  return p.entryTime !== null && p.entryTime <= time && p.entryPrice !== null ? p.entryPrice : p.maxEntry;
}

function riskAt(p: PaperPosition, time: number): number {
  return p.shares * Math.max(0, carriedPrice(p, time) - p.stop);
}

function equityAt(taken: readonly PaperPosition[], time: number, startingEquity: number): number {
  return taken.reduce(
    (acc, p) => acc + (p.status === "closed" && p.exitTime !== null && p.exitTime <= time ? (p.netPnl ?? 0) : 0),
    startingEquity,
  );
}

/** The first account limit `order` would break, checked in the order the scan checks them. */
function limitHit(
  order: PaperPosition,
  live: readonly PaperPosition[],
  equity: number,
  rules: AccountRules,
): Omit<SkippedOrder, "id"> | null {
  const time = order.signalTime;
  if (live.length >= rules.maxOpenPositions) {
    return { limit: "positions", reason: `The account already held ${rules.maxOpenPositions} positions` };
  }
  const { industry, sector } = order;
  if (industry !== null && live.filter((p) => p.industry === industry).length >= rules.maxPositionsPerIndustry) {
    return { limit: "industry", reason: `The account already held ${rules.maxPositionsPerIndustry} in ${industry}` };
  }
  if (sector !== null && live.filter((p) => p.sector === sector).length >= rules.maxPositionsPerSector) {
    return { limit: "sector", reason: `The account already held ${rules.maxPositionsPerSector} in ${sector}` };
  }
  const risk = live.reduce((acc, p) => acc + riskAt(p, time), riskAt(order, time));
  if (risk > (equity * rules.maxPortfolioHeatPct) / 100 + EPSILON) {
    return { limit: "heat", reason: `It would have put more than ${rules.maxPortfolioHeatPct}% of the account at risk` };
  }
  const used = live.reduce((acc, p) => acc + p.shares * carriedPrice(p, time), order.shares * carriedPrice(order, time));
  if (used > equity * rules.leverage + EPSILON) {
    return { limit: "buying-power", reason: "The account had too little buying power left" };
  }
  return null;
}

/** Replays the record's orders through one account with `rules`; within a scan, the best ranked goes first. */
export function accountView(positions: readonly PaperPosition[], rules: AccountRules): AccountView {
  const orders = [...positions].sort((a, b) => a.signalTime - b.signalTime || b.context.score - a.context.score);
  const taken: PaperPosition[] = [];
  const skipped: SkippedOrder[] = [];
  for (const order of orders) {
    const time = order.signalTime;
    const live = taken.filter((p) => holdsPlace(p, time));
    const hit = limitHit(order, live, equityAt(taken, time, rules.equity), rules);
    if (hit === null) taken.push(order);
    else skipped.push({ id: order.id, ...hit });
  }

  const closed = taken.filter((p) => p.status === "closed");
  const open = taken.filter((p) => p.status === "open" && p.entryPrice !== null);
  const realizedPnl = closed.reduce((acc, p) => acc + (p.netPnl ?? 0), 0);
  const equity = rules.equity + realizedPnl;
  const openRisk = open.reduce((acc, p) => acc + p.shares * Math.max(0, (p.entryPrice as number) - p.stop), 0);
  return {
    startingEquity: rules.equity,
    taken: taken.map((p) => p.id),
    skipped,
    realizedPnl,
    closedTrades: closed.length,
    meanR: closed.length === 0 ? null : closed.reduce((acc, p) => acc + (p.r ?? 0), 0) / closed.length,
    openPositions: open.length,
    unrealizedPnl: open.reduce((acc, p) => acc + (p.markPrice === null ? 0 : p.shares * (p.markPrice - (p.entryPrice as number))), 0),
    openRiskPct: equity > 0 ? (openRisk / equity) * 100 : 0,
  };
}

/**
 * Industries, and sectors spanning more than one industry, that hold two or more
 * open trades in the whole record, most risk first. Trades in one group tend to
 * move together, so the record's results count them as several bets when they
 * are closer to one. A sector made of one industry repeats that industry's row.
 */
export function clusters(positions: readonly PaperPosition[], taken: ReadonlySet<string>, equity: number): Cluster[] {
  const open = positions.filter((p) => p.status === "open" && p.entryPrice !== null);
  const pct = (dollars: number): number => (equity > 0 ? (dollars / equity) * 100 : 0);
  const summary = (members: readonly PaperPosition[]): Cluster["all"] => ({
    positions: members.length,
    riskPct: pct(members.reduce((acc, p) => acc + p.shares * Math.max(0, (p.entryPrice as number) - p.stop), 0)),
  });

  const rows: Cluster[] = [];
  for (const kind of ["industry", "sector"] as const) {
    const groups = new Map<string, PaperPosition[]>();
    for (const p of open) {
      const name = p[kind];
      if (name !== null) groups.set(name, [...(groups.get(name) ?? []), p]);
    }
    for (const [name, members] of groups) {
      if (members.length < 2) continue;
      if (kind === "sector" && new Set(members.map((p) => p.industry)).size < 2) continue;
      rows.push({ kind, name, all: summary(members), account: summary(members.filter((p) => taken.has(p.id))) });
    }
  }
  return rows.sort((a, b) => b.all.riskPct - a.all.riskPct);
}
