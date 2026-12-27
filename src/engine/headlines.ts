/**
 * Which headlines a model gets to read.
 *
 * TypeSafe's notes on Jev 1.13 warn that accuracy falls as unrelated text is added
 * and that dates are read as text, not as ordered quantities. So the time window,
 * the relevance test and the ordering are all settled here, in code; the models
 * only ever see recent headlines that are about the company in question.
 */

import type { NewsConfig } from "../config.ts";
import type { Headline } from "../data/types.ts";

const DAY = 86_400_000;

/**
 * Round-ups ("4 refiners to buy now") tag many tickers and are rarely about any one
 * of them. Two still allows the stories that matter most: a deal names the buyer
 * and the target.
 */
const MAX_TAGGED_SYMBOLS = 2;

export function selectHeadlines(
  headlines: readonly Headline[],
  providerSymbol: string,
  now: number,
  config: Pick<NewsConfig, "lookbackDays" | "maxHeadlines">,
): Headline[] {
  const since = now - config.lookbackDays * DAY;
  const seen = new Set<string>();
  const out: Headline[] = [];
  for (const h of [...headlines].sort((a, b) => b.published - a.published)) {
    if (h.published < since || h.published > now) continue;
    if (!h.relatedSymbols.includes(providerSymbol) || h.relatedSymbols.length > MAX_TAGGED_SYMBOLS) continue;
    const key = h.title.toLowerCase().replace(/\s+/g, " ").trim();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(h);
    if (out.length === config.maxHeadlines) break;
  }
  return out;
}
