/**
 * Does the page a Claude point cites really say it? The pure half of that check.
 *
 * A point is confirmed only if two independent things agree. Code checks the
 * figures: every number in the claim must appear on the page. Jev checks the event:
 * it is shown the claim with its numbers replaced by "[number]", plus a stretch of
 * the page, and asked a narrow yes/no question. Jev is never asked to judge a number,
 * and a model's confidence is never allowed to outvote a figure that is not there.
 *
 * Only Jev finding that the page does not state the event counts against a review.
 * A missing figure on its own leaves the point unclear: a rounded or differently
 * written number is the usual cause (seen live: "about 93x" against a page showing
 * a more exact figure, which Jev confirmed at 0.96).
 *
 * Figures are compared as digits only. Thousands separators, currency signs, "%"
 * and unit suffixes are dropped, and trailing zeros after a decimal point are
 * ignored, so "1,200", "$1200" and "1200.0" are the same figure and so are "45%"
 * and "45 percent". The consequence is that units and scale are not compared
 * ("$1.2bn" matches a page that says "1.2 million"), and that a figure written a
 * different way ("$1.2bn" against "$1,200 million", or a rounded 12% against 12.4%)
 * counts as missing. A missing figure only ever removes support, so being strict
 * costs a confirmation, never a wrong buy.
 */

import type { JevQuestion } from "../data/jev.ts";

export type PageStatus = "confirmed" | "not-confirmed" | "unclear" | "unreadable" | "unchecked";

/** What checking one cited page found. */
export interface PageCheck {
  /**
   * confirmed: the page states it. not-confirmed: Jev found the page does not state it.
   * unclear: Jev was not sure, or a figure is missing from the page. unreadable: the page could
   * not be fetched or had no text. unchecked: Jev was not available to ask.
   */
  status: PageStatus;
  /** The highest probability Jev gave that the page states the point; null when it was not asked. */
  probability: number | null;
  /** Figures of the claim (digits only) that the page never mentions. */
  missingFigures: string[];
}

export interface PageThresholds {
  /** From this probability, with no figure missing, the page counts as stating the point. */
  confirmAt: number;
  /** Below this probability the page counts as not stating it. */
  rejectBelow: number;
}

// An ISO date's month is skipped: pages write "October 28", so only its year and day are figures.
// A slash date is skipped as well but for its year, since day-first and month-first cannot be told apart.
const CLAIM_TOKEN = /(\d{4})-\d{1,2}-(\d{1,2})|\d{1,2}\/\d{1,2}\/(\d{4})|\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?/g;
const PAGE_TOKEN = /\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?/g;
/** A suffix that scales or labels a number ("1.2bn", "5m", "20k", "3x"); any other letters make it part of a name. */
const UNIT_SUFFIX = /^(?:mm|bn|tn|bps|[kmbtx])(?!\p{L})/iu;

function normalizeFigure(token: string): string {
  let figure = token.replace(/,/g, "");
  if (figure.includes(".")) figure = figure.replace(/0+$/, "").replace(/\.$/, "");
  return figure.replace(/^0+(?=\d)/, "");
}

/**
 * The numbers a claim states, as digits with a decimal point, in order and without repeats.
 * A number glued to letters is a name, not a figure ("Q3", "FY2026", "5G", "3rd"), because
 * a page may spell it out ("third quarter"); "1.2bn", "5m" and "45%" are figures.
 */
export function figuresIn(text: string): string[] {
  const figures: string[] = [];
  for (const m of text.matchAll(CLAIM_TOKEN)) {
    const start = m.index;
    if (m[1] !== undefined) {
      figures.push(normalizeFigure(m[1]), normalizeFigure(m[2] as string));
      continue;
    }
    if (m[3] !== undefined) {
      figures.push(m[3]);
      continue;
    }
    if (start > 0 && /[\p{L}\p{N}]/u.test(text[start - 1] as string)) continue;
    const after = text.slice(start + m[0].length, start + m[0].length + 4);
    if (/^\p{L}/u.test(after) && !UNIT_SUFFIX.test(after)) continue;
    figures.push(normalizeFigure(m[0]));
  }
  return [...new Set(figures)];
}

/** Every number on a page, however it is attached to words or dates; being generous here avoids false alarms. */
function figuresOnPage(page: string): Set<string> {
  return new Set([...page.matchAll(PAGE_TOKEN)].map((m) => normalizeFigure(m[0])));
}

/** Figures the claim states that the page never mentions. */
export function missingFigures(claim: string, page: string): string[] {
  const onPage = figuresOnPage(page);
  return figuresIn(claim).filter((f) => !onPage.has(f));
}

const MASK_TOKEN = /\d{4}-\d{1,2}-\d{1,2}|\d{1,2}\/\d{1,2}\/\d{2,4}|[$€£¥]?\d+(?:,\d{3})*(?:\.\d+)?(?:%|(?:mm|bn|tn|bps|[kmbtx])(?!\p{L}))?/giu;

/** The claim with every number, including its currency sign, "%" or unit, replaced by "[number]". */
export function maskFigures(claim: string): string {
  return claim.replace(MASK_TOKEN, "[number]");
}

/**
 * Consecutive pieces of a page's start, each at most `maxChars` long and cut at a
 * line break or a space where one is near. Jev reads one piece per request, and
 * only the first `maxChunks` pieces: the news is at the top of a page and the rest
 * is mostly menus and related links. Empty for a page with no text.
 */
export function pageChunks(text: string, maxChars = 6000, maxChunks = 3): string[] {
  if (!Number.isInteger(maxChars) || maxChars < 1) throw new Error("pageChunks: maxChars must be a positive integer");
  if (!Number.isInteger(maxChunks) || maxChunks < 1) throw new Error("pageChunks: maxChunks must be a positive integer");
  const whole = text.trim();
  const chunks: string[] = [];
  let start = 0;
  while (start < whole.length && chunks.length < maxChunks) {
    let end = Math.min(start + maxChars, whole.length);
    if (end < whole.length) {
      const nearEnough = start + Math.ceil(maxChars / 2);
      const lineBreak = whole.lastIndexOf("\n", end);
      const space = whole.lastIndexOf(" ", end);
      const cut = lineBreak >= nearEnough ? lineBreak : space >= nearEnough ? space : -1;
      if (cut !== -1) end = cut;
    }
    const chunk = whole.slice(start, end).trim();
    if (chunk.length > 0) chunks.push(chunk);
    start = end;
  }
  return chunks;
}

/**
 * Whether a page states the fact a claim gives. The claim reaches Jev with its figures
 * masked (see maskFigures): Jev judges the event, code judges the numbers.
 */
export const PAGE_SUPPORTS_CLAIM = {
  type: "noul",
  instructions: "Does `page` state the fact that `claim` gives about `company`?",
  criteria: {
    true:
      "Yes: the page states the same event or fact about this company. Figures in the claim are shown as [number] and are checked separately: judge the event, not the figures.",
    false:
      "No: the page does not state it, states something different, or states it about another company. A page that only mentions the topic counts as no.",
  },
} as const satisfies JevQuestion;

export const PAGE_QUESTIONS = { pageSupportsClaim: PAGE_SUPPORTS_CLAIM } as const satisfies Record<string, JevQuestion>;

/** The state Jev sees: the company, the claim without its numbers, and one piece of the page. */
export function buildPageState(company: string, claim: string, chunk: string): Record<string, unknown> {
  return { company, claim: maskFigures(claim), page: chunk };
}

/**
 * Turns Jev's answers for one page into a verdict.
 *
 * `probabilities` holds one answer per piece of the page Jev read: null when Jev was
 * not available (unchecked), an empty list when there was no page text (unreadable).
 * The most favourable piece decides, since the fact may sit in only one of them. A
 * missing figure keeps the point from being confirmed but does not reject it.
 */
export function judgePage(probabilities: readonly number[] | null, missing: readonly string[], thresholds: PageThresholds): PageCheck {
  if (probabilities === null) return { status: "unchecked", probability: null, missingFigures: [] };
  if (probabilities.length === 0) return { status: "unreadable", probability: null, missingFigures: [] };
  const probability = Math.max(...probabilities);
  const status: PageStatus =
    probability < thresholds.rejectBelow ? "not-confirmed" : probability >= thresholds.confirmAt && missing.length === 0 ? "confirmed" : "unclear";
  return { status, probability, missingFigures: [...missing] };
}
