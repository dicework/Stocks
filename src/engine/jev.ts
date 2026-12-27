/**
 * Jev news check: narrow yes/no questions about each candidate's recent headlines.
 *
 * TypeSafe's notes on Jev 1.13 say it "is not a calculator", that its score levels
 * are weak in numerical calibration, and that it answers best when asked narrow,
 * literal questions about the text in front of it. So Jev is never shown prices,
 * ratios or growth rates: the engine already measures those exactly, and asking
 * a model to re-judge them adds noise, not information. It reads headlines, which
 * is judgement code cannot make.
 *
 * Nothing here can invent a fact. Answers are typed probabilities about the given
 * headlines only; with no headlines, Jev is not asked at all. The window, the
 * relevance filter and every date comparison happen in code (headlines.ts).
 *
 * Titles can hide the news ("Why is the stock moving?" over an earnings miss), so
 * Jev also reads each article in full for the warning signs, one article at a
 * time, and every flag it raises that way names the article it came from.
 *
 * Each question runs independently over the same state. The flags are recorded
 * beside the decision and change it only when config says so.
 */

import type { FunnelConfig } from "../config.ts";
import { fingerprint } from "../core/math.ts";
import type { Fundamentals, Headline } from "../data/types.ts";
import type { JevAnswer, JevClient, JevQuestion } from "../data/jev.ts";

export const JEV_QUESTIONS = {
  takeoverAgreed: {
    type: "noul",
    instructions: "Does any headline in `headlines` report that `company` has agreed to be acquired by, or merged into, another company?",
    criteria: {
      true: "Yes: a headline reports a signed or agreed deal under which another company or an investor group buys this company.",
      false:
        "No: no headline reports such a deal. Rumours, talks, unsolicited bids that have not been agreed, and deals in which this company is the buyer all count as no.",
    },
  },
  shareSale: {
    type: "noul",
    instructions: "Does any headline in `headlines` report a sale of new or existing shares of `company` to the public?",
    criteria: {
      true:
        "Yes: a headline reports a share offering, a secondary offering by a large holder, a private placement, an at-the-market programme, or a convertible note offering.",
      false: "No: no headline reports such a sale. Share buybacks and routine insider trades count as no.",
    },
  },
  missOrGuidanceCut: {
    type: "noul",
    instructions:
      "Does any headline in `headlines` report that `company` missed earnings or revenue expectations, or lowered its own guidance or forecast?",
    criteria: {
      true: "Yes: a headline reports results below expectations, or a cut to the company's own guidance or forecast.",
      false:
        "No: no headline reports a miss or a guidance cut. Beating expectations, reaffirmed guidance and analysts changing their own estimates count as no.",
    },
  },
  regulatorOrAccounting: {
    type: "noul",
    instructions:
      "Does any headline in `headlines` report a government investigation, a regulatory action, a product recall, a short-seller report or an accounting problem involving `company`?",
    criteria: {
      true:
        "Yes: for example an SEC or Justice Department probe, an FDA rejection or warning letter, a recall, a short-seller report, a delayed filing or a restatement.",
      false:
        "No: none of these is reported. Advertisements from law firms inviting shareholders to join a class action count as no.",
    },
  },
  downgrade: {
    type: "noul",
    instructions: "Does any headline in `headlines` report an analyst lowering the rating of `company` stock?",
    criteria: {
      true: "Yes: a headline reports a rating downgrade, for example from buy to hold.",
      false: "No: no headline reports a rating downgrade. Price-target changes without a rating change, and upgrades, count as no.",
    },
  },
  beatOrRaise: {
    type: "noul",
    instructions:
      "Does any headline in `headlines` report that `company` beat earnings or revenue expectations, or raised its own guidance or forecast?",
    criteria: {
      true: "Yes: a headline reports results above expectations, or an increase to the company's own guidance or forecast.",
      false: "No: no headline reports a beat or a raise.",
    },
  },
  companySetback: {
    type: "noul",
    instructions:
      "Does any headline in `headlines` report a business setback specific to `company`, such as the loss of a major customer or contract, the sudden departure of its chief executive or chief financial officer, a failed product, drug trial or launch, a lost court case, or a serious outage or cyberattack?",
    criteria: {
      true: "Yes: a headline reports such a setback at this company.",
      false:
        "No: no such setback at this company is reported. News about its whole industry, the economy or the market, analyst rating or price-target changes, and routine executive appointments count as no.",
    },
  },
} as const satisfies Record<string, JevQuestion>;

export type JevQuestionId = keyof typeof JEV_QUESTIONS;

/** In the order the questions are asked and shown. */
export const QUESTION_IDS = Object.keys(JEV_QUESTIONS) as JevQuestionId[];

/** Events that make buying now a poor idea whatever the chart says. */
export const RED_FLAGS: readonly JevQuestionId[] = ["takeoverAgreed", "shareSale", "missOrGuidanceCut", "regulatorOrAccounting"];

/** Plain-language names for the dashboard and the decision's warnings. */
export const EVENT_LABELS: Record<JevQuestionId, string> = {
  takeoverAgreed: "an agreed takeover (the price usually stays pinned near the deal price)",
  shareSale: "a share sale, which adds supply",
  missOrGuidanceCut: "an earnings miss or a forecast cut",
  regulatorOrAccounting: "a regulator, recall, short-seller or accounting problem",
  downgrade: "an analyst downgrade",
  beatOrRaise: "an earnings beat or a raised forecast",
  companySetback: "a setback at the company itself, such as a lost customer, a departing chief executive or a failed product",
};

/** Short names, for sentences that already say what the news reports. */
export const EVENT_NAMES: Record<JevQuestionId, string> = {
  takeoverAgreed: "an agreed takeover",
  shareSale: "a share sale",
  missOrGuidanceCut: "an earnings miss or a forecast cut",
  regulatorOrAccounting: "a regulator, recall, short-seller or accounting problem",
  downgrade: "an analyst downgrade",
  beatOrRaise: "an earnings beat or a raised forecast",
  companySetback: "a setback at the company itself",
};

/** Warning signs also looked for in each article's full text. */
export const ARTICLE_EVENTS = ["takeoverAgreed", "shareSale", "missOrGuidanceCut", "regulatorOrAccounting", "downgrade", "companySetback"] as const;
export type ArticleEvent = (typeof ARTICLE_EVENTS)[number];

/**
 * Articles recap older events as background ("Baird downgraded the stock on Aug.
 * 21") and Jev cannot judge dates, so each question says in so many words that
 * only the article's own news counts. On the hand-checked set this cleared every
 * old-news flag and kept every real one. "Beat or raise" stays with the titles:
 * promotional articles are made of past beats, so full text only added noise.
 */
const NEWS_ONLY =
  " Count only what the article reports as its news; anything it recalls from earlier weeks or months as background counts as no.";

function forArticle(q: JevQuestion): JevQuestion {
  const instructions = q.instructions.replace("any headline in `headlines`", "`article`");
  if (instructions === q.instructions) throw new Error("Jev article question: the headline wording to replace is missing");
  return { ...q, instructions: instructions + NEWS_ONLY };
}

export const ARTICLE_QUESTIONS = Object.fromEntries(ARTICLE_EVENTS.map((id) => [id, forArticle(JEV_QUESTIONS[id])])) as Record<
  ArticleEvent,
  JevQuestion
>;

/** Changes with the article questions, so saved answers to older wording are never reused. */
export const ARTICLE_QUESTIONS_VERSION = fingerprint(JSON.stringify(ARTICLE_QUESTIONS));

/** What Jev found in one article's full text; kept per article, so a later scan need not ask again. */
export interface ArticleCheck {
  /** The provider's story id. */
  id: string;
  title: string;
  url: string | null;
  published: number;
  probabilities: Record<ArticleEvent, number>;
}

export interface Evidence {
  title: string;
  url: string | null;
  published: number;
  probability: number;
}

export interface JevAssessment {
  /** Model that answered; null when there were no headlines and Jev was not asked. */
  model: string | null;
  /** Headlines Jev read; the full list is stored on the candidate. */
  headlineCount: number;
  /** Full articles Jev read for the warning signs. */
  articlesRead: number;
  /** Probability, per question, that the recent news reports the event: the higher of titles and articles. */
  probabilities: Partial<Record<JevQuestionId, number>>;
  /** Events whose probability reached the threshold, in question order. */
  detected: JevQuestionId[];
  /** True when any detected event is a red flag. */
  flagged: boolean;
  /** For each detected event, the articles whose full text reports it, most certain first. */
  evidence: Partial<Record<ArticleEvent, Evidence[]>>;
  /** Tokens of the titles question; article tokens are counted where the articles are read. */
  inputTokens: number;
}

/** The state Jev sees: the company and its headlines, nothing it could miscalculate. */
export function buildJevState(fundamentals: Fundamentals, headlines: readonly Headline[]): Record<string, unknown> {
  return {
    company: fundamentals.name ?? fundamentals.symbol,
    ticker: fundamentals.symbol,
    headlines: headlines.map((h) => h.title),
  };
}

function probabilityOf(answers: Record<string, JevAnswer>, id: string): number {
  const p = answers[id]?.noul;
  if (typeof p !== "number" || !Number.isFinite(p) || p < 0 || p > 1) {
    throw new Error(`Jev returned no usable probability for ${id}: ${String(p)}`);
  }
  return p;
}

/** The state for one article: the company, the headline and the text, cut to a readable length. */
export function buildArticleState(fundamentals: Fundamentals, headline: Headline, text: string, maxChars: number): Record<string, unknown> {
  return {
    company: fundamentals.name ?? fundamentals.symbol,
    ticker: fundamentals.symbol,
    headline: headline.title,
    article: text.slice(0, maxChars),
  };
}

export async function checkArticle(
  client: JevClient,
  fundamentals: Fundamentals,
  headline: Headline & { id: string },
  text: string,
  maxChars: number,
): Promise<{ check: ArticleCheck; inputTokens: number }> {
  const response = await client.systemOne(buildArticleState(fundamentals, headline, text, maxChars), ARTICLE_QUESTIONS);
  const probabilities = Object.fromEntries(ARTICLE_EVENTS.map((id) => [id, probabilityOf(response.answers, id)])) as Record<ArticleEvent, number>;
  return {
    check: { id: headline.id, title: headline.title, url: headline.url, published: headline.published, probabilities },
    inputTokens: response.usage.input_tokens,
  };
}

/** Combines the titles answer with the article checks: an event counts when either reports it. */
export function toAssessment(
  model: string,
  answers: Record<string, JevAnswer>,
  headlineCount: number,
  inputTokens: number,
  config: FunnelConfig,
  articles: readonly ArticleCheck[] = [],
): JevAssessment {
  const probabilities: Partial<Record<JevQuestionId, number>> = {};
  for (const id of QUESTION_IDS) probabilities[id] = probabilityOf(answers, id);
  const evidence: JevAssessment["evidence"] = {};
  for (const id of ARTICLE_EVENTS) {
    probabilities[id] = Math.max(probabilities[id] as number, ...articles.map((a) => a.probabilities[id]));
    const reports = articles
      .filter((a) => a.probabilities[id] >= config.jevFlagProbability)
      .sort((a, b) => b.probabilities[id] - a.probabilities[id])
      .slice(0, 3);
    if (reports.length > 0) {
      evidence[id] = reports.map((a) => ({ title: a.title, url: a.url, published: a.published, probability: a.probabilities[id] }));
    }
  }
  const detected = QUESTION_IDS.filter((id) => (probabilities[id] as number) >= config.jevFlagProbability);
  return {
    model,
    headlineCount,
    articlesRead: articles.length,
    probabilities,
    detected,
    flagged: detected.some((id) => RED_FLAGS.includes(id)),
    evidence,
    inputTokens,
  };
}

/** How the check came out, for the paper record's comparison of Jev's calls. */
export function newsOutcome(jev: JevAssessment | null): "flagged" | "clear" | "no_headlines" | null {
  if (jev === null) return null;
  if (jev.headlineCount === 0) return "no_headlines";
  return jev.flagged ? "flagged" : "clear";
}

export async function assessWithJev(
  client: JevClient,
  fundamentals: Fundamentals,
  headlines: readonly Headline[],
  config: FunnelConfig,
  articles: readonly ArticleCheck[] = [],
): Promise<JevAssessment> {
  // Nothing to read means nothing to judge; asking anyway would invite a guess.
  if (headlines.length === 0) {
    return { model: null, headlineCount: 0, articlesRead: 0, probabilities: {}, detected: [], flagged: false, evidence: {}, inputTokens: 0 };
  }
  const response = await client.systemOne(buildJevState(fundamentals, headlines), JEV_QUESTIONS);
  return toAssessment(response.model, response.answers, headlines.length, response.usage.input_tokens, config, articles);
}
