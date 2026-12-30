/**
 * Reads the page behind every news point of a review and records whether it
 * says what the point claims (the I/O half of engine/source-check.ts).
 *
 * Only points citing a page the review's searches returned ("search") or one of the
 * headlines it was given ("headline") are read; "data" points cite no page and
 * "unverified" ones already count against the review. A point's figures are matched
 * against the page in code; Jev is asked only whether the page states the event,
 * with the figures masked out. Without a Jev client nothing is read and every such
 * point is left "unchecked". A page that cannot be had is "unreadable", which never
 * confirms and never rejects.
 */

import type { AppConfig } from "../config.ts";
import { AI_TITLES, aiOf } from "../data/ai.ts";
import { fetchPageText } from "../data/pages.ts";
import type { JevClient } from "../data/jev.ts";
import type { Headline, MarketDataProvider } from "../data/types.ts";
import { type DeepAnalysis, normalizeUrl, type SourcedPoint, withPageChecks } from "../engine/deep-analysis.ts";
import { buildPageState, judgePage, missingFigures, PAGE_QUESTIONS, type PageCheck, pageChunks } from "../engine/source-check.ts";
import { mapLimit } from "./scan.ts";

export interface SourceCheckOptions {
  company: string;
  /** The headlines the review was given. */
  headlines: readonly Headline[];
  provider: Pick<MarketDataProvider, "articleText">;
  /** Null when there is no Jev key: nothing is checked. */
  jev: Pick<JevClient, "systemOne"> | null;
  config: Pick<AppConfig, "ai" | "deepAnalysis" | "news">;
  log: (message: string) => void;
  /** For tests; defaults to fetching the page over the network. */
  fetchPage?: (url: string) => Promise<string | null>;
}

const errorMessage = (error: unknown): string => (error instanceof Error ? error.message : String(error));

const isPageBacked = (p: SourcedPoint): boolean => p.check === "search" || p.check === "headline";

/**
 * The review with each news point's page check attached. Never throws because a page
 * or Jev failed: that point just ends up "unreadable" or "unchecked".
 */
export async function checkSources(review: DeepAnalysis, options: SourceCheckOptions): Promise<DeepAnalysis> {
  const { jev, config, log } = options;
  const name = AI_TITLES[aiOf(review)];
  const points = [...review.catalysts, ...review.risks, ...review.upcomingEvents];
  const minConviction = config.ai[aiOf(review)].standoutMinConviction;
  if (jev === null) {
    const unchecked = judgePage(null, [], thresholds(config));
    if (points.some(isPageBacked)) log(`Jev is off, so the pages ${name} cites were not read to see whether they say what it claims`);
    return withPageChecks(review, points.map((p) => (isPageBacked(p) ? unchecked : null)), minConviction);
  }

  const failures: string[] = [];
  const pages = new Map<string, Promise<string | null>>();
  const pageText = (point: SourcedPoint): Promise<string | null> => {
    const key = normalizeUrl(point.source);
    if (key === null) return Promise.resolve(null);
    let text = pages.get(key);
    if (text === undefined) {
      text = readPage(point, key, options).catch((error: unknown) => {
        failures.push(errorMessage(error));
        return null;
      });
      pages.set(key, text);
    }
    return text;
  };

  const checks = await mapLimit(points, config.deepAnalysis.pageConcurrency, async (point): Promise<PageCheck | null> => {
    if (!isPageBacked(point)) return null;
    const text = await pageText(point);
    return text === null ? judgePage([], [], thresholds(config)) : askJev(point, text, jev, options, failures);
  });

  const checked = checks.filter((c): c is PageCheck => c !== null);
  if (checked.length > 0) {
    const count = (status: PageCheck["status"]): number => checked.filter((c) => c.status === status).length;
    log(
      `Checked ${name}'s sources: ${count("confirmed")} confirmed, ${count("not-confirmed")} not confirmed, ` +
        `${count("unclear")} unclear, ${count("unreadable")} unreadable`,
    );
  }
  if (failures.length > 0) log(`${failures.length} page or Jev request(s) failed while checking sources; first: ${failures[0]}`);
  return withPageChecks(review, checks, minConviction);
}

function thresholds(config: Pick<AppConfig, "deepAnalysis">): { confirmAt: number; rejectBelow: number } {
  return { confirmAt: config.deepAnalysis.pageConfirmAt, rejectBelow: config.deepAnalysis.pageRejectBelow };
}

/** The text behind a cited URL: the provider's article for a headline, the page itself for a search result. */
async function readPage(point: SourcedPoint, key: string, options: SourceCheckOptions): Promise<string | null> {
  if (point.check === "headline") {
    const headline = options.headlines.find((h) => h.url !== null && normalizeUrl(h.url) === key);
    return headline === undefined ? null : options.provider.articleText(headline);
  }
  return (options.fetchPage ?? fetchPageText)(point.source);
}

/**
 * Jev's reading of one page, one request per piece of it (the highest answer wins),
 * combined with the figures the page is missing. A piece Jev cannot answer is left
 * out; with no answer at all the point stays unchecked.
 */
async function askJev(
  point: SourcedPoint,
  text: string,
  jev: Pick<JevClient, "systemOne">,
  options: SourceCheckOptions,
  failures: string[],
): Promise<PageCheck> {
  const { deepAnalysis, news } = options.config;
  const chunks = pageChunks(text, news.maxArticleChars, deepAnalysis.pageMaxChunks);
  if (chunks.length === 0) return judgePage([], [], thresholds(options.config));
  const answers: number[] = [];
  for (const chunk of chunks) {
    try {
      const response = await jev.systemOne(buildPageState(options.company, point.text, chunk), PAGE_QUESTIONS);
      const probability = response.answers.pageSupportsClaim?.noul;
      if (typeof probability !== "number" || !Number.isFinite(probability) || probability < 0 || probability > 1) {
        throw new Error(`Jev returned no usable probability: ${String(probability)}`);
      }
      answers.push(probability);
    } catch (error) {
      failures.push(errorMessage(error));
    }
  }
  return judgePage(answers.length === 0 ? null : answers, missingFigures(point.text, text), thresholds(options.config));
}
