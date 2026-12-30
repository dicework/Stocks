/**
 * Asking the AIs that are signed in: the same job for each of them, or one job that a
 * single answer is enough for. When one of two fails, the other one's answer stands.
 */

import { AI_TITLES, type AiName } from "../data/ai.ts";
import type { DeepAnalyst } from "../engine/deep-analysis.ts";
import type { TrendAnalyst } from "../engine/trend-review.ts";

/** One AI, set up as its panel says, for each kind of job. */
export interface AiClient {
  name: AiName;
  /** Checks a stock on Momentum and Corrections. */
  stocks: DeepAnalyst;
  /** Reviews a company and writes the weekly summary on Trends. */
  trends: TrendAnalyst;
}

export interface AiFailure {
  ai: AiName;
  message: string;
}

export interface Answers<T> {
  answers: T[];
  /** The AIs that gave none, and why. */
  failed: AiFailure[];
}

const reason = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** One message for everything that failed; the AI is named when there is more than one. */
const allFailed = (failed: readonly AiFailure[]): Error =>
  new Error(failed.length === 1 ? (failed[0] as AiFailure).message : failed.map((f) => `${AI_TITLES[f.ai]}: ${f.message}`).join(" · "));

/** Asks every AI at the same time. Rejects only when none of them answered. */
export async function askEach<A extends { name: AiName }, T>(ais: readonly A[], ask: (ai: A) => Promise<T>): Promise<Answers<T>> {
  if (ais.length === 0) throw new Error("no AI to ask");
  const settled = await Promise.allSettled(ais.map((ai) => ask(ai)));
  const failed = settled.flatMap((s, i) => (s.status === "rejected" ? [{ ai: (ais[i] as A).name, message: reason(s.reason) }] : []));
  if (failed.length === ais.length) throw allFailed(failed);
  return { answers: settled.flatMap((s) => (s.status === "fulfilled" ? [s.value] : [])), failed };
}

/** For a job one answer is enough for: the first AI does it, and the next one only when it could not. */
export async function askFirst<A extends { name: AiName }, T>(ais: readonly A[], ask: (ai: A) => Promise<T>, log: (message: string) => void): Promise<T> {
  if (ais.length === 0) throw new Error("no AI to ask");
  const failed: AiFailure[] = [];
  for (const ai of ais) {
    try {
      return await ask(ai);
    } catch (error) {
      failed.push({ ai: ai.name, message: reason(error) });
      if (failed.length < ais.length) log(`${AI_TITLES[ai.name]} could not do it (${reason(error)}); asking the other one`);
    }
  }
  throw allFailed(failed);
}
