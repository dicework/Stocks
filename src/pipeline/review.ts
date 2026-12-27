/**
 * Applying an on-demand Claude review to a saved scan and to the paper journal.
 *
 * Pure functions: the I/O around them lives in app.ts.
 */

import type { Strategy } from "../config.ts";
import { applyDeepAnalysis } from "../engine/decision.ts";
import type { DeepAnalysis } from "../engine/deep-analysis.ts";
import type { Journal } from "../journal/journal.ts";
import { type Candidate, mapLimit, orderCandidates, type ScanResult, statusCounts } from "./scan.ts";

/**
 * Claude reviews in flight at once during a batch: a batch of 30 takes about a
 * quarter of an hour, and the plan's limits are not used up in one burst.
 */
export const REVIEW_CONCURRENCY = 2;

const DAY = 86_400_000;

/** A Claude review as kept for good, with the scan it was made for. */
export interface SavedReview {
  symbol: string;
  /** The trading day of the scan it reviewed. */
  scanDate: string;
  review: DeepAnalysis;
  /**
   * The list it was asked from. Its verdict weighs that list's plan, so it is shown
   * with that list only. Reviews saved before there were two lists carry none.
   */
  strategy?: Strategy;
}

export function findCandidate(scan: ScanResult, symbol: string): Candidate {
  const wanted = symbol.trim().toUpperCase();
  const candidate = scan.candidates.find((c) => c.fundamentals.symbol.toUpperCase() === wanted);
  if (candidate === undefined) throw new Error(`${symbol} is not in the latest scan`);
  return candidate;
}

/**
 * The scan with each stock's newest saved review attached.
 *
 * A review made for this scan's trading day counts in full. One from an earlier
 * scan is attached as earlier and keeps shaping the decision for `keepDays` after
 * it was made, the window the news is read over: a problem Claude found does not
 * go away overnight. After that it is shown for reference only. Decisions are
 * always rebuilt from the scan's own, so a newer review replaces an older one's
 * effect instead of stacking on it.
 */
export function withSavedReviews(scan: ScanResult, saved: readonly SavedReview[], keepDays: number): ScanResult {
  const list = scan.strategy ?? "momentum";
  const newest = new Map<string, SavedReview>();
  for (const s of saved) {
    if ((s.strategy ?? "momentum") !== list) continue;
    const key = s.symbol.toUpperCase();
    const held = newest.get(key);
    if (held === undefined || s.review.analyzedAt > held.review.analyzedAt) newest.set(key, s);
  }
  const candidates = orderCandidates(
    scan.candidates.map((c): Candidate => {
      const s = newest.get(c.fundamentals.symbol.toUpperCase());
      if (s === undefined) return { ...c, deep: null, deepFrom: null, decision: c.scanDecision };
      const earlier = s.scanDate !== scan.asOfDate;
      const counts = !earlier || scan.generatedAt - s.review.analyzedAt <= keepDays * DAY;
      return {
        ...c,
        deep: s.review,
        deepFrom: { scanDate: s.scanDate, counts },
        decision: counts ? applyDeepAnalysis(c.scanDecision, s.review, c.fundamentals.symbol, earlier) : c.scanDecision,
      };
    }),
  );
  return { ...scan, candidates, funnel: { ...scan.funnel, ...statusCounts(candidates) } };
}

/**
 * The stocks a batch review of the top `top` covers: Buy first, then Watch, in the
 * order the dashboard lists them, leaving out any already reviewed for this scan.
 * A review carried over from an earlier scan does not count as done.
 */
export function pickForReview(scan: ScanResult, top: number): string[] {
  if (!Number.isInteger(top) || top < 1) throw new Error("top must be a positive whole number");
  return scan.candidates
    .filter((c) => c.decision.status !== "avoid")
    .slice(0, top)
    .filter((c) => c.deep === null || (c.deepFrom?.scanDate ?? scan.asOfDate) !== scan.asOfDate)
    .map((c) => c.fundamentals.symbol);
}

export interface BatchProgress {
  total: number;
  /** Reviews finished, whether they succeeded or failed. */
  done: number;
  /** Stocks under review right now. */
  active: string[];
  failed: Array<{ symbol: string; message: string }>;
  /** What the completed reviews would have cost at API list prices; nothing is charged on a plan. */
  costUsd: number;
  /** True once a stop request has left stocks unreviewed. */
  stopped: boolean;
}

/**
 * Runs `review` over `symbols`, `concurrency` at a time. A failure on one stock is
 * recorded and the batch goes on. `shouldStop` is checked before each new review;
 * reviews already running are allowed to finish, so none of the plan is used for nothing.
 */
export async function reviewInBatches(
  symbols: readonly string[],
  review: (symbol: string) => Promise<DeepAnalysis>,
  options: { concurrency: number; shouldStop: () => boolean; onProgress: (progress: BatchProgress) => void },
): Promise<BatchProgress> {
  const progress: BatchProgress = { total: symbols.length, done: 0, active: [], failed: [], costUsd: 0, stopped: false };
  const report = (): void => options.onProgress({ ...progress, active: [...progress.active], failed: [...progress.failed] });
  await mapLimit(symbols, options.concurrency, async (symbol) => {
    if (options.shouldStop()) {
      progress.stopped = true;
      return;
    }
    progress.active.push(symbol);
    report();
    try {
      // Await first: `total += await x` reads the total before waiting, so two
      // reviews finishing in turn would each overwrite the other's cost.
      const result = await review(symbol);
      progress.costUsd += result.costUsd;
    } catch (error) {
      progress.failed.push({ symbol, message: error instanceof Error ? error.message : String(error) });
    }
    progress.active = progress.active.filter((s) => s !== symbol);
    progress.done += 1;
    report();
  });
  report();
  return progress;
}

/**
 * Records the review's verdict on the paper trade the same scan opened for the
 * stock. The trade itself is left alone: keeping it, verdict attached, is what
 * later shows whether trades Claude warned about really did worse.
 */
export function tagJournalWithReview(journal: Journal, symbol: string, scanDate: string, review: DeepAnalysis): Journal {
  return {
    ...journal,
    positions: journal.positions.map((p) =>
      p.symbol === symbol && p.context.scanDate === scanDate
        ? { ...p, context: { ...p.context, deepVerdict: review.verdict, deepConviction: review.conviction } }
        : p,
    ),
  };
}
