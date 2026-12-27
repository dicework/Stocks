/**
 * Follow-up of Jev's news check: do the stocks it flags move worse than the ones it clears?
 *
 * With Jev deciding, a flagged stock never becomes a paper trade, so the paper record
 * can no longer compare the two. This follows every stock Jev's news check read, bought
 * or not, for fixed numbers of sessions after the scan and compares it with the market
 * over the same sessions. Jev never sees a price here: all the arithmetic is in code.
 *
 * Nothing here reads a bar before the scan's own or touches the network. A stock counts
 * again in the same group only after REPEAT_AFTER_DAYS, so the overlapping windows of one
 * stock are not mistaken for separate evidence.
 */

import type { FunnelConfig, Strategy } from "../config.ts";
import type { Bar } from "../core/indicators.ts";
import { mean, variance } from "../core/math.ts";
import { MIN_TRADES_FOR_INFERENCE } from "../core/metrics.ts";
import type { Status } from "../engine/decision.ts";
import { type JevQuestionId, newsOutcome, QUESTION_IDS, RED_FLAGS } from "../engine/jev.ts";
import type { ScanResult } from "../pipeline/scan.ts";

const DAY = 86_400_000;

export type NewsGroup = "flagged" | "clear" | "no_headlines";

const GROUPS: readonly NewsGroup[] = ["flagged", "clear", "no_headlines"];

/** Sessions after the scan at which each stock's move is measured. */
export const FOLLOW_UP_SESSIONS = [10, 20] as const;

/** About 20 sessions: the longest window, so a stock's windows never overlap in the same group. */
export const REPEAT_AFTER_DAYS = 28;

/** Fewer calendar days than this cannot hold the shortest horizon's sessions, so no history is fetched yet. */
export const FIRST_CHECK_AFTER_DAYS = 14;

/** |t| beyond this is unlikely by chance alone (two-sided 5%). */
const SIGNIFICANT_T = 1.96;

const NO_SIGNAL_BAR = "no price on the scan's day; the listing may have changed";

export interface FollowUpObservation {
  /** `${symbol}-${scanDate}` */
  id: string;
  symbol: string;
  providerSymbol: string;
  scanDate: string;
  /** Time of the bar the scan was computed on; the sessions are counted from it. */
  signalTime: number;
  group: NewsGroup;
  /** The red flags Jev found; empty unless the stock was flagged. */
  events: JevQuestionId[];
  /** How sure Jev was, per question it was asked; a scan from before a question existed has no entry for it. */
  probabilities: Partial<Record<JevQuestionId, number>>;
  /** Every question Jev answered Yes to, red flag or not. */
  detected: JevQuestionId[];
  /** What the decision was, to tell the stocks that were bought from those that were not. */
  status: Status;
  /** Fractions, aligned with FOLLOW_UP_SESSIONS; null until that many sessions have closed after the signal. */
  stockReturn: (number | null)[];
  marketReturn: (number | null)[];
  /** Why the stock can never be priced; null while it can. */
  unpriced: string | null;
}

/** 2: observations carry Jev's probabilities and every event it found. */
export const FOLLOW_UP_VERSION = 2;

export interface FollowUpFile {
  version: typeof FOLLOW_UP_VERSION;
  lists: Record<Strategy, FollowUpObservation[]>;
}

export function emptyFollowUp(): FollowUpFile {
  return { version: FOLLOW_UP_VERSION, lists: { momentum: [], dip: [] } };
}

/** A file of another version lacks fields this one reads; it is rebuilt from the saved scans instead. */
export function isCurrentFollowUp(file: { version?: unknown } | null): file is FollowUpFile {
  return file !== null && file.version === FOLLOW_UP_VERSION;
}

/**
 * One observation per stock whose news was read. A scan from before the current
 * questions has no yes/no flag: its answers were to other questions, so they are
 * skipped rather than counted as "clear".
 */
export function observationsFromScan(scan: ScanResult): FollowUpObservation[] {
  const out: FollowUpObservation[] = [];
  for (const c of scan.candidates) {
    const group = newsOutcome(c.jev);
    if (group === null || c.jev === null || typeof c.jev.flagged !== "boolean") continue;
    out.push({
      id: `${c.fundamentals.symbol}-${scan.asOfDate}`,
      symbol: c.fundamentals.symbol,
      providerSymbol: c.fundamentals.providerSymbol,
      scanDate: scan.asOfDate,
      signalTime: c.technical.snapshot.time,
      group,
      events: group === "flagged" ? c.jev.detected.filter((id) => RED_FLAGS.includes(id)) : [],
      probabilities: { ...c.jev.probabilities },
      detected: [...c.jev.detected],
      status: c.decision.status,
      stockReturn: FOLLOW_UP_SESSIONS.map(() => null),
      marketReturn: FOLLOW_UP_SESSIONS.map(() => null),
      unpriced: null,
    });
  }
  return out;
}

/**
 * Adds a scan's observations. Re-running a day replaces that day. A stock already
 * followed in the same group within REPEAT_AFTER_DAYS before is not added again.
 */
export function addScanObservations(existing: readonly FollowUpObservation[], scan: ScanResult): FollowUpObservation[] {
  const all = existing.filter((o) => o.scanDate !== scan.asOfDate);
  const window = REPEAT_AFTER_DAYS * DAY;
  for (const next of observationsFromScan(scan)) {
    const repeat = all.some(
      (o) => o.symbol === next.symbol && o.group === next.group && o.signalTime >= next.signalTime - window && o.signalTime < next.signalTime,
    );
    if (!repeat) all.push(next);
  }
  return all.sort((a, b) => a.signalTime - b.signalTime || (a.symbol < b.symbol ? -1 : a.symbol > b.symbol ? 1 : 0));
}

function isWaiting(o: FollowUpObservation): boolean {
  return o.unpriced === null && FOLLOW_UP_SESSIONS.some((_, k) => o.stockReturn[k] == null || o.marketReturn[k] == null);
}

/** The observations worth fetching prices for: still unfilled, and old enough to have a first result. */
export function awaitingPrices(observations: readonly FollowUpObservation[], now: number): FollowUpObservation[] {
  const cutoff = now - FIRST_CHECK_AFTER_DAYS * DAY;
  return observations.filter((o) => isWaiting(o) && o.signalTime <= cutoff);
}

function change(from: number | undefined, to: number | undefined): number | null {
  return from === undefined || to === undefined || !(from > 0) ? null : to / from - 1;
}

/**
 * Fills in the moves that the bars now cover. The market's move is read from the
 * market bar with the same time as the stock's, never by position, so a missing day
 * in either series cannot shift one against the other. Values already filled stay.
 */
export function fillReturns(o: FollowUpObservation, bars: readonly Bar[], marketBars: readonly Bar[]): FollowUpObservation {
  if (o.unpriced !== null) return o;
  const series = [...bars].sort((a, b) => a.time - b.time);
  const start = series.findIndex((b) => b.time === o.signalTime);
  if (start < 0) return series.some((b) => b.time > o.signalTime) ? { ...o, unpriced: NO_SIGNAL_BAR } : o;

  const marketClose = new Map(marketBars.map((b) => [b.time, b.close]));
  const base = series[start]?.close;
  const marketBase = marketClose.get(o.signalTime);
  const stockReturn = FOLLOW_UP_SESSIONS.map((_, k) => o.stockReturn[k] ?? null);
  const marketReturn = FOLLOW_UP_SESSIONS.map((_, k) => o.marketReturn[k] ?? null);
  FOLLOW_UP_SESSIONS.forEach((sessions, k) => {
    const later = series[start + sessions];
    if (later === undefined) return;
    stockReturn[k] ??= change(base, later.close);
    marketReturn[k] ??= change(marketBase, marketClose.get(later.time));
  });
  return { ...o, stockReturn, marketReturn };
}

export type FollowUpVerdict = "too-few" | "worse" | "no-difference" | "better";

export interface GroupSummary {
  /** Stocks with both a stock and a market result at this horizon. */
  n: number;
  /** Mean of (stock move − market move), in percent. */
  meanExcessPct: number | null;
  /** Share of stocks that beat the market, in percent. */
  beatMarketPct: number | null;
}

export interface EventSummary {
  event: JevQuestionId;
  n: number;
  meanExcessPct: number | null;
}

/** Stocks whose news had headlines, split by whether Jev answered Yes to one question. */
export interface QuestionSummary {
  question: JevQuestionId;
  yes: GroupSummary;
  no: GroupSummary;
  /** Yes mean minus no mean, in percentage points. */
  differencePct: number | null;
  standardError: number | null;
  t: number | null;
  verdict: FollowUpVerdict;
}

/** How sure Jev was about its most likely red flag: under the unsure cut-off, between the two, or at the flag threshold. */
export type CertaintyBand = "low" | "unsure" | "high";

const BANDS: readonly CertaintyBand[] = ["low", "unsure", "high"];

export interface HorizonSummary {
  sessions: number;
  groups: Record<NewsGroup, GroupSummary>;
  /** Flagged stocks by the red flag Jev found; a stock with two appears under both. */
  events: EventSummary[];
  /** Every question, in the order they are asked. */
  questions: QuestionSummary[];
  /** Stocks with headlines, by Jev's highest red-flag probability. */
  certainty: Array<{ band: CertaintyBand; summary: GroupSummary }>;
  /** Flagged mean minus clear mean, in percentage points. */
  differencePct: number | null;
  /** Welch standard error of that difference. */
  standardError: number | null;
  t: number | null;
  verdict: FollowUpVerdict;
}

export interface FollowUpSummary {
  observations: number;
  /** Followed but at least one horizon is not reached yet. */
  waiting: number;
  unpriced: number;
  /** Stocks needed in each of the flagged and clear groups before a verdict is offered. */
  neededPerGroup: number;
  horizons: HorizonSummary[];
}

function groupSummary(excess: readonly number[]): GroupSummary {
  if (excess.length === 0) return { n: 0, meanExcessPct: null, beatMarketPct: null };
  return {
    n: excess.length,
    meanExcessPct: mean(excess),
    beatMarketPct: (excess.filter((x) => x > 0).length / excess.length) * 100,
  };
}

/** Stock move minus market move in percent, or null while either is unknown. */
function excessPct(o: FollowUpObservation, k: number): number | null {
  const stock = o.stockReturn[k];
  const market = o.marketReturn[k];
  return typeof stock === "number" && typeof market === "number" ? (stock - market) * 100 : null;
}

function excessOf(observations: readonly FollowUpObservation[], k: number): number[] {
  return observations.flatMap((o) => excessPct(o, k) ?? []);
}

/** Welch's test of the first group minus the second: they may differ in size and spread. Needs two stocks in each. */
function welch(first: readonly number[], second: readonly number[]): { standardError: number | null; t: number | null; difference: number | null } {
  if (first.length === 0 || second.length === 0) return { standardError: null, t: null, difference: null };
  const difference = mean(first) - mean(second);
  if (first.length < 2 || second.length < 2) return { standardError: null, t: null, difference };
  const standardError = Math.sqrt(variance(first, 1) / first.length + variance(second, 1) / second.length);
  return { standardError, t: standardError > 0 ? difference / standardError : null, difference };
}

function verdictOf(firstN: number, secondN: number, t: number | null): FollowUpVerdict {
  if (firstN < MIN_TRADES_FOR_INFERENCE || secondN < MIN_TRADES_FOR_INFERENCE || t === null) return "too-few";
  if (t < -SIGNIFICANT_T) return "worse";
  return t > SIGNIFICANT_T ? "better" : "no-difference";
}

/** Jev's highest probability among the red flags; null when it answered none of them. */
function topRedFlagProbability(o: FollowUpObservation): number | null {
  const found = RED_FLAGS.flatMap((id) => o.probabilities[id] ?? []);
  return found.length === 0 ? null : Math.max(...found);
}

function bandOf(probability: number, bands: Pick<FunnelConfig, "jevUnsureFrom" | "jevFlagProbability">): CertaintyBand {
  if (probability < bands.jevUnsureFrom) return "low";
  return probability < bands.jevFlagProbability ? "unsure" : "high";
}

/**
 * `bands` are the cut points of Jev's certainty: below `jevUnsureFrom` it was sure of
 * nothing, from `jevFlagProbability` its answer counted as Yes. Questions and bands
 * only count stocks whose news had headlines.
 */
export function summarizeFollowUp(
  observations: readonly FollowUpObservation[],
  bands: Pick<FunnelConfig, "jevUnsureFrom" | "jevFlagProbability">,
): FollowUpSummary {
  const byGroup = Object.fromEntries(GROUPS.map((g) => [g, observations.filter((o) => o.group === g)])) as Record<NewsGroup, FollowUpObservation[]>;
  const events = RED_FLAGS.filter((id) => byGroup.flagged.some((o) => o.events.includes(id)));
  const withNews = observations.filter((o) => o.group !== "no_headlines");
  const inBand = (band: CertaintyBand): FollowUpObservation[] =>
    withNews.filter((o) => {
      const top = topRedFlagProbability(o);
      return top !== null && bandOf(top, bands) === band;
    });
  const horizons = FOLLOW_UP_SESSIONS.map((sessions, k): HorizonSummary => {
    const excess = Object.fromEntries(GROUPS.map((g) => [g, excessOf(byGroup[g], k)])) as Record<NewsGroup, number[]>;
    const { standardError, t, difference } = welch(excess.flagged, excess.clear);
    return {
      sessions,
      groups: Object.fromEntries(GROUPS.map((g) => [g, groupSummary(excess[g])])) as Record<NewsGroup, GroupSummary>,
      events: events.map((event) => {
        const { n, meanExcessPct } = groupSummary(excessOf(byGroup.flagged.filter((o) => o.events.includes(event)), k));
        return { event, n, meanExcessPct };
      }),
      questions: QUESTION_IDS.map((question): QuestionSummary => {
        // A scan from before the question existed never answered it, which is not the same as No.
        const asked = withNews.filter((o) => o.probabilities[question] !== undefined);
        const yes = excessOf(asked.filter((o) => o.detected.includes(question)), k);
        const no = excessOf(asked.filter((o) => !o.detected.includes(question)), k);
        const gap = welch(yes, no);
        return {
          question,
          yes: groupSummary(yes),
          no: groupSummary(no),
          differencePct: gap.difference,
          standardError: gap.standardError,
          t: gap.t,
          verdict: verdictOf(yes.length, no.length, gap.t),
        };
      }),
      certainty: BANDS.map((band) => ({ band, summary: groupSummary(excessOf(inBand(band), k)) })),
      differencePct: difference,
      standardError,
      t,
      verdict: verdictOf(excess.flagged.length, excess.clear.length, t),
    };
  });
  return {
    observations: observations.length,
    waiting: observations.filter(isWaiting).length,
    unpriced: observations.filter((o) => o.unpriced !== null).length,
    neededPerGroup: MIN_TRADES_FOR_INFERENCE,
    horizons,
  };
}
