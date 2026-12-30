/**
 * Applying the on-demand reviews of Claude and Codex to a saved scan and to the paper journal.
 *
 * Pure functions: the I/O around them lives in app.ts.
 */

import type { Strategy } from "../config.ts";
import { AI_NAMES, type AiName, aiOf } from "../data/ai.ts";
import { applyReviews } from "../engine/decision.ts";
import type { DeepAnalysis } from "../engine/deep-analysis.ts";
import type { Journal } from "../journal/journal.ts";
import type { AiFailure, Answers } from "./ask-ais.ts";
import { type Candidate, type CandidateReview, mapLimit, orderCandidates, type ScanResult, statusCounts } from "./scan.ts";

/**
 * Stocks under review at once during a batch: a batch of 30 takes about a quarter
 * of an hour, and a plan's limits are not used up in one burst.
 */
export const REVIEW_CONCURRENCY = 2;

const DAY = 86_400_000;

/** A review as kept for good, with the scan it was made for. */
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
 * The scan with each stock's newest saved review by each AI attached.
 *
 * A review made for this scan's trading day counts in full. One from an earlier
 * scan is attached as earlier and keeps shaping the decision for `keepDays` after
 * it was made, the window the news is read over: a problem a review found does not
 * go away overnight. After that it is shown for reference only. Decisions are
 * always rebuilt from the scan's own, so a newer review replaces an older one's
 * effect instead of stacking on it.
 */
export function withSavedReviews(scan: ScanResult, saved: readonly SavedReview[], keepDays: number): ScanResult {
  const list = scan.strategy ?? "momentum";
  const newest = new Map<string, SavedReview>();
  const keyOf = (symbol: string, ai: AiName): string => `${ai} ${symbol.toUpperCase()}`;
  for (const s of saved) {
    if ((s.strategy ?? "momentum") !== list) continue;
    const key = keyOf(s.symbol, aiOf(s.review));
    const held = newest.get(key);
    if (held === undefined || s.review.analyzedAt > held.review.analyzedAt) newest.set(key, s);
  }
  const candidates = orderCandidates(
    scan.candidates.map((c): Candidate => {
      const { symbol } = c.fundamentals;
      const isEarlier = (s: { scanDate: string }): boolean => s.scanDate !== scan.asOfDate;
      const reviews = AI_NAMES.flatMap((ai): CandidateReview[] => {
        const s = newest.get(keyOf(symbol, ai));
        return s === undefined ? [] : [{ review: s.review, scanDate: s.scanDate, counts: !isEarlier(s) || scan.generatedAt - s.review.analyzedAt <= keepDays * DAY }];
      });
      const counted = reviews.filter((r) => r.counts).map((r) => ({ review: r.review, earlier: isEarlier(r) }));
      return { ...c, reviews, decision: counted.length === 0 ? c.scanDecision : applyReviews(c.scanDecision, counted, symbol) };
    }),
  );
  return { ...scan, candidates, funnel: { ...scan.funnel, ...statusCounts(candidates) } };
}

/**
 * The stocks a batch review of the top `top` covers, and which of `ais` each still
 * needs: Buy first, then Watch, in the order the dashboard lists them, leaving out any
 * that all of them reviewed for this scan. A review carried over from an earlier scan
 * does not count as done.
 */
export function pickForReview(scan: ScanResult, top: number, ais: readonly AiName[]): Array<{ symbol: string; ais: AiName[] }> {
  if (!Number.isInteger(top) || top < 1) throw new Error("top must be a positive whole number");
  return scan.candidates
    .filter((c) => c.decision.status !== "avoid")
    .slice(0, top)
    .map((c) => {
      const done = c.reviews.filter((r) => r.scanDate === scan.asOfDate).map((r) => aiOf(r.review));
      return { symbol: c.fundamentals.symbol, ais: ais.filter((ai) => !done.includes(ai)) };
    })
    .filter((pick) => pick.ais.length > 0);
}

export interface BatchProgress {
  total: number;
  /** Reviews finished, whether they succeeded or failed. */
  done: number;
  /** Stocks under review right now. */
  active: string[];
  failed: Array<{ symbol: string; message: string }>;
  /** Stocks one AI reviewed while the other one gave no answer. */
  partly: Array<{ symbol: string } & AiFailure>;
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
  review: (symbol: string) => Promise<Answers<DeepAnalysis>>,
  options: { concurrency: number; shouldStop: () => boolean; onProgress: (progress: BatchProgress) => void },
): Promise<BatchProgress> {
  const progress: BatchProgress = { total: symbols.length, done: 0, active: [], failed: [], partly: [], stopped: false };
  const report = (): void => options.onProgress({ ...progress, active: [...progress.active], failed: [...progress.failed], partly: [...progress.partly] });
  await mapLimit(symbols, options.concurrency, async (symbol) => {
    if (options.shouldStop()) {
      progress.stopped = true;
      return;
    }
    progress.active.push(symbol);
    report();
    try {
      const { failed } = await review(symbol);
      progress.partly.push(...failed.map((f) => ({ symbol, ...f })));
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
 * later shows whether trades an AI warned about really did worse.
 */
export function tagJournalWithReview(journal: Journal, symbol: string, scanDate: string, review: DeepAnalysis): Journal {
  const said = aiOf(review) === "codex"
    ? { codexVerdict: review.verdict, codexConviction: review.conviction }
    : { deepVerdict: review.verdict, deepConviction: review.conviction };
  return {
    ...journal,
    positions: journal.positions.map((p) => (p.symbol === symbol && p.context.scanDate === scanDate ? { ...p, context: { ...p.context, ...said } } : p)),
  };
}
