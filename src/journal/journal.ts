/**
 * Paper-trading journal: the forward track record.
 *
 * Every "ready" decision becomes a paper position with the exact plan the
 * dashboard showed. Positions are then advanced against real daily bars with the
 * same conservative fill rules the backtest uses. Unlike a backtest, nothing here
 * can be contaminated by hindsight, because the signal was recorded before the
 * outcome existed. That makes it the only honest test of the Jev, Claude and Codex layers.
 *
 * Advancing is a pure function of the stored plan and the bars after the signal,
 * so re-running it on the same data always gives the same journal.
 */

import type { AppConfig } from "../config.ts";
import { type ExitReason, nightsHeld, settleLong, simulateEntry, simulateExit } from "../core/fills.ts";
import type { Bar } from "../core/indicators.ts";
import type { ClosedTrade, EquityPoint } from "../core/metrics.ts";
import type { AiName } from "../data/ai.ts";
import type { SetupType } from "../engine/technical.ts";

export interface SignalContext {
  scanDate: string;
  score: number;
  setup: SetupType;
  /**
   * Outcome of Jev's news check at signal time, or null when it did not run.
   * Entries written before 2026-09-23 carry the retired `jevAction` field instead
   * and are left out of the comparison: they answered different questions.
   */
  jevNews: "flagged" | "clear" | "no_headlines" | null;
  /** What Claude's review for the same scan said; null without one. */
  deepVerdict: string | null;
  deepConviction: number | null;
  /** The same for Codex; absent on trades from before it was added. */
  codexVerdict?: string | null;
  codexConviction?: number | null;
}

export type PositionStatus = "pending" | "open" | "closed" | "cancelled";

export interface PaperPosition {
  id: string;
  symbol: string;
  providerSymbol: string;
  industry: string | null;
  sector: string | null;
  /** Time of the bar the signal was computed on. Entry happens on the next one. */
  signalTime: number;
  plannedEntry: number;
  maxEntry: number;
  stop: number;
  target: number;
  shares: number;
  status: PositionStatus;
  entryTime: number | null;
  entryPrice: number | null;
  exitTime: number | null;
  exitPrice: number | null;
  exitReason: ExitReason | null;
  barsHeld: number;
  netPnl: number | null;
  r: number | null;
  cancelReason: string | null;
  /** Latest completed close seen for the symbol, for unrealised profit and loss. */
  markPrice: number | null;
  markTime: number | null;
  context: SignalContext;
}

export interface Journal {
  version: 1;
  /** The account size when the record began; reports use the size in settings. */
  startingEquity: number;
  positions: PaperPosition[];
}

export function emptyJournal(startingEquity: number): Journal {
  return { version: 1, startingEquity, positions: [] };
}

const isLive = (p: PaperPosition): boolean => p.status === "pending" || p.status === "open";

/** Starting equity plus realised profit and loss. Open positions are not marked up. */
export function realizedEquity(journal: Journal): number {
  return journal.positions.reduce((acc, p) => acc + (p.status === "closed" ? (p.netPnl ?? 0) : 0), journal.startingEquity);
}

export interface NewSignal {
  symbol: string;
  providerSymbol: string;
  industry: string | null;
  sector: string | null;
  signalTime: number;
  plannedEntry: number;
  maxEntry: number;
  stop: number;
  target: number;
  shares: number;
  context: SignalContext;
}

/**
 * The journal without the orders that a scan dated `scanDate` placed and that have
 * not filled yet. Re-running that day's scan replaces them instead of counting
 * them as positions already held, which would crowd out the very same ideas.
 */
export function withoutPendingFrom(journal: Journal, scanDate: string): Journal {
  return {
    ...journal,
    positions: journal.positions.filter((p) => !(p.status === "pending" && p.context.scanDate === scanDate)),
  };
}

/** Adds a pending paper position unless the symbol already has a live one. */
export function addSignal(journal: Journal, signal: NewSignal): Journal {
  if (journal.positions.some((p) => p.symbol === signal.symbol && isLive(p))) return journal;
  if (!Number.isInteger(signal.shares) || signal.shares <= 0) {
    throw new Error(`addSignal: ${signal.symbol} has no tradable share count`);
  }
  const position: PaperPosition = {
    ...signal,
    id: `${signal.symbol}-${signal.signalTime}`,
    status: "pending",
    entryTime: null,
    entryPrice: null,
    exitTime: null,
    exitPrice: null,
    exitReason: null,
    barsHeld: 0,
    netPnl: null,
    r: null,
    cancelReason: null,
    markPrice: null,
    markTime: null,
  };
  return { ...journal, positions: [...journal.positions, position] };
}

/** Re-derives a position's state from its plan and every bar after the signal. */
export function advancePosition(position: PaperPosition, bars: readonly Bar[], config: AppConfig): PaperPosition {
  if (position.status === "cancelled" || position.status === "closed") return position;

  const after = bars.filter((b) => b.time > position.signalTime).sort((a, b) => a.time - b.time);
  const latest = after[after.length - 1];
  const reset: PaperPosition = {
    ...position,
    markPrice: latest?.close ?? position.markPrice,
    markTime: latest?.time ?? position.markTime,
    status: "pending",
    entryTime: null,
    entryPrice: null,
    exitTime: null,
    exitPrice: null,
    exitReason: null,
    barsHeld: 0,
    netPnl: null,
    r: null,
    cancelReason: null,
  };
  const first = after[0];
  if (first === undefined) return reset;

  const entry = simulateEntry(first, { stop: position.stop, target: position.target, maxEntry: position.maxEntry });
  if (!entry.filled) return { ...reset, status: "cancelled", cancelReason: entry.reason };

  const open: PaperPosition = { ...reset, status: "open", entryTime: first.time, entryPrice: entry.price };

  for (let i = 0; i < after.length; i++) {
    const bar = after[i] as Bar;
    const held = i + 1;
    let exit = simulateExit(bar, position.stop, position.target, i === 0);
    if (exit === null && held >= config.journal.maxHoldingDays) exit = { price: bar.close, reason: "time" };
    if (exit !== null) {
      const trip = settleLong(position.shares, entry.price, exit.price, position.stop, config.costs, nightsHeld(first.time, bar.time));
      return {
        ...open,
        status: "closed",
        barsHeld: held,
        exitTime: bar.time,
        exitPrice: exit.price,
        exitReason: exit.reason,
        netPnl: trip.netPnl,
        r: trip.r,
      };
    }
  }
  return { ...open, barsHeld: after.length };
}

export function toClosedTrade(p: PaperPosition): ClosedTrade {
  if (p.status !== "closed" || p.entryTime === null || p.exitTime === null) {
    throw new Error(`toClosedTrade: ${p.id} is not closed`);
  }
  return {
    symbol: p.symbol,
    entryTime: p.entryTime,
    exitTime: p.exitTime,
    entry: p.entryPrice as number,
    exit: p.exitPrice as number,
    stop: p.stop,
    shares: p.shares,
    side: "long",
    pnl: p.netPnl as number,
    r: p.r as number,
    exitReason: p.exitReason as string,
  };
}

/** Realised equity stepped at each exit, starting from the first signal. */
export function equityCurve(journal: Journal): EquityPoint[] {
  const closed = journal.positions.filter((p) => p.status === "closed").sort((a, b) => (a.exitTime ?? 0) - (b.exitTime ?? 0));
  const firstSignal = Math.min(...journal.positions.map((p) => p.signalTime));
  const curve: EquityPoint[] = [{ time: Number.isFinite(firstSignal) ? firstSignal : Date.now(), equity: journal.startingEquity }];
  let equity = journal.startingEquity;
  for (const p of closed) {
    equity += p.netPnl ?? 0;
    curve.push({ time: p.exitTime as number, equity });
  }
  return curve;
}

export interface LayerComparison {
  layer: "jev" | AiName;
  group: string;
  trades: number;
  meanR: number;
  winRatePct: number;
}

/**
 * Mean R of closed trades grouped by what each model layer said at signal time.
 * If trades Jev flagged do no worse than the ones it cleared, the layer is not
 * earning its place, however sure it sounded.
 */
export function compareLayers(journal: Journal): LayerComparison[] {
  const closed = journal.positions.filter((p) => p.status === "closed" && p.r !== null);
  const groups = new Map<string, { layer: LayerComparison["layer"]; group: string; rs: number[] }>();
  const push = (layer: LayerComparison["layer"], group: string | null, r: number): void => {
    if (group === null) return;
    const key = `${layer}:${group}`;
    const entry = groups.get(key) ?? { layer, group, rs: [] };
    entry.rs.push(r);
    groups.set(key, entry);
  };
  for (const p of closed) {
    const r = p.r as number;
    push("jev", p.context.jevNews ?? null, r);
    push("claude", p.context.deepVerdict, r);
    push("codex", p.context.codexVerdict ?? null, r);
  }
  return [...groups.values()].map(({ layer, group, rs }) => ({
    layer,
    group,
    trades: rs.length,
    meanR: rs.reduce((a, b) => a + b, 0) / rs.length,
    winRatePct: (rs.filter((r) => r > 0).length / rs.length) * 100,
  }));
}
