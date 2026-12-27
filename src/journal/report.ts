/**
 * Journal summary for the dashboard and the command line: live positions with
 * unrealised results, the closed-trade track record, the layer comparison, what
 * one account with the owner's limits could have held, and where the open
 * trades bunch together.
 */

import type { RiskConfig } from "../config.ts";
import { performanceReport, type PerformanceReport } from "../core/metrics.ts";
import { accountView, type AccountView, type Cluster, clusters } from "./account.ts";
import {
  compareLayers,
  equityCurve,
  type Journal,
  type LayerComparison,
  type PaperPosition,
  realizedEquity,
  toClosedTrade,
} from "./journal.ts";

export interface LivePosition {
  position: PaperPosition;
  /** Unrealised profit at the mark, before exit costs. Null while pending. */
  unrealizedPnl: number | null;
  unrealizedR: number | null;
  /** How far the mark has travelled from entry toward the target, 0 at entry, 1 at target. */
  progressToTarget: number | null;
}

export interface JournalReport {
  /** The account size in settings. */
  startingEquity: number;
  /** Starting equity plus every closed idea's profit: a sum over the signals, not an account. */
  realizedEquity: number;
  live: LivePosition[];
  /** Every open idea at its latest close, before exit costs. */
  unrealizedPnl: number;
  closed: PaperPosition[];
  cancelled: number;
  performance: PerformanceReport | null;
  layers: LayerComparison[];
  account: AccountView;
  clusters: Cluster[];
}

function live(p: PaperPosition): LivePosition {
  if (p.status !== "open" || p.entryPrice === null || p.markPrice === null) {
    return { position: p, unrealizedPnl: null, unrealizedR: null, progressToTarget: null };
  }
  const risk = p.entryPrice - p.stop;
  const move = p.markPrice - p.entryPrice;
  return {
    position: p,
    unrealizedPnl: p.shares * move,
    unrealizedR: risk > 0 ? move / risk : null,
    progressToTarget: p.target > p.entryPrice ? move / (p.target - p.entryPrice) : null,
  };
}

/**
 * Results are measured against the account size in settings, as the owner's
 * positions are. The record's own starting equity is the size when it began and
 * goes stale when settings change.
 */
export function journalReport(journal: Journal, rules: RiskConfig): JournalReport {
  const record: Journal = { ...journal, startingEquity: rules.equity };
  const closed = record.positions
    .filter((p) => p.status === "closed")
    .sort((a, b) => (b.exitTime ?? 0) - (a.exitTime ?? 0));
  const account = accountView(record.positions, rules);
  const running = record.positions.filter((p) => p.status === "open" || p.status === "pending").map(live);
  return {
    startingEquity: record.startingEquity,
    realizedEquity: realizedEquity(record),
    live: running,
    unrealizedPnl: running.reduce((acc, l) => acc + (l.unrealizedPnl ?? 0), 0),
    closed,
    cancelled: record.positions.filter((p) => p.status === "cancelled").length,
    performance: closed.length === 0 ? null : performanceReport(equityCurve(record), closed.map(toClosedTrade)),
    layers: compareLayers(record),
    account,
    clusters: clusters(record.positions, new Set(account.taken), account.startingEquity + account.realizedPnl),
  };
}
