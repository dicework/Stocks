import { describe, it } from "node:test";

import { DEFAULT_CONFIG } from "../config.ts";
import { equal, throwsMatching } from "../core/testing.ts";
import { type JevAnswer, type JevClient, validateQuestions } from "../data/jev.ts";
import type { Fundamentals, Headline } from "../data/types.ts";
import {
  ARTICLE_EVENTS,
  ARTICLE_QUESTIONS,
  ARTICLE_QUESTIONS_VERSION,
  type ArticleCheck,
  assessWithJev,
  buildJevState,
  checkArticle,
  JEV_QUESTIONS,
  newsOutcome,
  RED_FLAGS,
  toAssessment,
} from "./jev.ts";

const funnel = DEFAULT_CONFIG.funnel;
const company = { symbol: "HPE", name: "Hewlett Packard Enterprise Company" } as Fundamentals;
const headline = (title: string): Headline => ({ id: null, title, source: "Zacks", published: 1, relatedSymbols: ["NYSE:HPE"], url: "https://example.com" });

/** Answers every question with probability 0.05, except those given. */
function answers(yes: Partial<Record<keyof typeof JEV_QUESTIONS, number>> = {}): Record<string, JevAnswer> {
  return Object.fromEntries(Object.keys(JEV_QUESTIONS).map((id) => [id, { type: "noul" as const, noul: yes[id as keyof typeof JEV_QUESTIONS] ?? 0.05 }]));
}

describe("JEV_QUESTIONS", () => {
  it("passes the API's own limits and asks only about the headlines", () => {
    validateQuestions(JEV_QUESTIONS);
    for (const q of Object.values(JEV_QUESTIONS)) {
      equal(q.type, "noul");
      equal(q.instructions.includes("`headlines`"), true);
    }
  });

  it("asks seven questions, the company-specific setback last", () => {
    equal(Object.keys(JEV_QUESTIONS), ["takeoverAgreed", "shareSale", "missOrGuidanceCut", "regulatorOrAccounting", "downgrade", "beatOrRaise", "companySetback"]);
  });

  it("never lets the setback question gate a buy", () => {
    equal(RED_FLAGS.includes("companySetback"), false);
  });
});

describe("ARTICLE_QUESTIONS", () => {
  it("asks about one article, counts only its own news, and leaves good news to the titles", () => {
    validateQuestions(ARTICLE_QUESTIONS);
    equal(Object.keys(ARTICLE_QUESTIONS), [...ARTICLE_EVENTS]);
    equal("beatOrRaise" in ARTICLE_QUESTIONS, false);
    for (const q of Object.values(ARTICLE_QUESTIONS)) {
      equal(q.instructions.includes("`article`"), true);
      equal(q.instructions.includes("`headlines`"), false);
      equal(q.instructions.endsWith("anything it recalls from earlier weeks or months as background counts as no."), true);
    }
    equal(/^[0-9a-f]{8}$/.test(ARTICLE_QUESTIONS_VERSION), true);
  });

  it("reads each article for the company-specific setback too, which retires answers saved to the five older questions", () => {
    equal(ARTICLE_EVENTS.includes("companySetback"), true);
    equal(ARTICLE_QUESTIONS.companySetback.instructions.startsWith("Does `article` report a business setback specific to `company`"), true);
    // "80443b22" is the version the saved article answers carried before the question was added.
    equal(ARTICLE_QUESTIONS_VERSION === "80443b22", false);
  });
});

describe("checkArticle", () => {
  it("shows Jev the headline and the article cut to length, and keeps its answers", async () => {
    let seen: Record<string, unknown> = {};
    const client = {
      systemOne: async (state: Record<string, unknown>) => {
        seen = state;
        const answers = Object.fromEntries(ARTICLE_EVENTS.map((id) => [id, { type: "noul" as const, noul: id === "shareSale" ? 0.9 : 0.1 }]));
        return { model: "jev", answers, usage: { input_tokens: 700, output_tokens: 0 } };
      },
    } as unknown as JevClient;
    const h = { ...headline("Halozyme prices $1.3B convertible notes"), id: "tv:1" };
    const { check, inputTokens } = await checkArticle(client, company, h, "x".repeat(50), 20);
    equal(seen, { company: "Hewlett Packard Enterprise Company", ticker: "HPE", headline: h.title, article: "x".repeat(20) });
    equal(check.id, "tv:1");
    equal(check.probabilities.shareSale, 0.9);
    equal(inputTokens, 700);
  });

  it("asks the article the company-setback question and keeps the answer", async () => {
    let asked: string[] = [];
    const client = {
      systemOne: async (_state: Record<string, unknown>, questions: Record<string, unknown>) => {
        asked = Object.keys(questions);
        const answers = Object.fromEntries(ARTICLE_EVENTS.map((id) => [id, { type: "noul" as const, noul: id === "companySetback" ? 0.85 : 0.1 }]));
        return { model: "jev", answers, usage: { input_tokens: 10, output_tokens: 0 } };
      },
    } as unknown as JevClient;
    const { check } = await checkArticle(client, company, { ...headline("Customer walks away"), id: "tv:2" }, "text", 100);
    equal(asked.includes("companySetback"), true);
    equal(check.probabilities.companySetback, 0.85);
  });
});

describe("buildJevState", () => {
  it("holds the company and headline titles only: no numbers to miscalculate", () => {
    const state = buildJevState(company, [headline("HPE beats estimates"), headline("HPE downgraded at Evercore")]);
    equal(state, {
      company: "Hewlett Packard Enterprise Company",
      ticker: "HPE",
      headlines: ["HPE beats estimates", "HPE downgraded at Evercore"],
    });
  });
});

describe("toAssessment", () => {
  it("detects events at or above the threshold and flags only the red ones", () => {
    const t = funnel.jevFlagProbability;
    const a = toAssessment("jev", answers({ downgrade: t, beatOrRaise: 0.99, shareSale: t - 1e-9 }), 4, 120, funnel);
    equal(a.detected, ["downgrade", "beatOrRaise"]);
    equal(a.flagged, false);

    const b = toAssessment("jev", answers({ takeoverAgreed: 0.95 }), 4, 120, funnel);
    equal(b.detected, ["takeoverAgreed"]);
    equal(b.flagged, true);
    equal(newsOutcome(b), "flagged");
    equal(newsOutcome(a), "clear");
    equal(newsOutcome(null), null);
  });

  it("refuses an answer without a usable probability", () => {
    throwsMatching(() => toAssessment("jev", { ...answers(), shareSale: { type: "noul" } }, 1, 1, funnel), /shareSale/);
    throwsMatching(() => toAssessment("jev", { ...answers(), shareSale: { type: "noul", noul: 1.2 } }, 1, 1, funnel), /shareSale/);
  });

  const article = (id: string, p: Partial<ArticleCheck["probabilities"]>): ArticleCheck => ({
    id,
    title: `story ${id}`,
    url: `https://example.com/${id}`,
    published: 1,
    probabilities: { takeoverAgreed: 0.05, shareSale: 0.05, missOrGuidanceCut: 0.05, regulatorOrAccounting: 0.05, downgrade: 0.05, companySetback: 0.05, ...p },
  });

  it("flags an event an article reports even when no title shows it, and says which article", () => {
    const a = toAssessment("jev", answers(), 3, 100, funnel, [article("a", { missOrGuidanceCut: 0.95 }), article("b", {})]);
    equal(a.detected, ["missOrGuidanceCut"]);
    equal(a.flagged, true);
    equal(a.probabilities.missOrGuidanceCut, 0.95);
    equal(a.evidence.missOrGuidanceCut?.map((e) => e.title), ["story a"]);
    equal(a.articlesRead, 2);
  });

  it("keeps the most certain three articles as evidence", () => {
    const reports = [0.8, 0.99, 0.75, 0.9].map((p, i) => article(String(i), { downgrade: p }));
    const a = toAssessment("jev", answers(), 4, 100, funnel, reports);
    equal(a.evidence.downgrade?.map((e) => e.probability), [0.99, 0.9, 0.8]);
  });

  it("detects a company setback from a title or an article without ever calling it a red flag", () => {
    const fromTitle = toAssessment("jev", answers({ companySetback: 0.9 }), 3, 100, funnel);
    equal(fromTitle.detected, ["companySetback"]);
    equal(fromTitle.flagged, false);
    equal(newsOutcome(fromTitle), "clear");

    const fromArticle = toAssessment("jev", answers(), 3, 100, funnel, [article("a", { companySetback: 0.95 })]);
    equal(fromArticle.detected, ["companySetback"]);
    equal(fromArticle.flagged, false);
    equal(fromArticle.probabilities.companySetback, 0.95);
    equal(fromArticle.evidence.companySetback?.map((e) => e.title), ["story a"]);
    equal(newsOutcome(fromArticle), "clear");
  });

  it("never lets an article decide the good-news question", () => {
    const a = toAssessment("jev", answers({ beatOrRaise: 0.2 }), 1, 100, funnel, [article("a", { shareSale: 0.1 })]);
    equal(a.probabilities.beatOrRaise, 0.2);
    equal(a.detected, []);
  });
});

describe("assessWithJev", () => {
  it("does not ask Jev anything when there are no headlines to read", async () => {
    const client = {
      systemOne: async () => {
        throw new Error("must not be called");
      },
    } as unknown as JevClient;
    const a = await assessWithJev(client, company, [], funnel);
    equal(a.model, null);
    equal(a.detected, []);
    equal(newsOutcome(a), "no_headlines");
  });

  it("asks the company-setback question about the titles, with the others", async () => {
    let asked: string[] = [];
    const client = {
      systemOne: async (_state: Record<string, unknown>, questions: Record<string, unknown>) => {
        asked = Object.keys(questions);
        return { model: "jev", answers: answers({ companySetback: 0.8 }), usage: { input_tokens: 10, output_tokens: 0 } };
      },
    } as unknown as JevClient;
    const a = await assessWithJev(client, company, [headline("HPE loses its largest customer")], funnel);
    equal(asked, Object.keys(JEV_QUESTIONS));
    equal(asked.includes("companySetback"), true);
    equal(a.detected, ["companySetback"]);
    equal(a.flagged, false);
  });
});
