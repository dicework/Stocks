import { describe, it } from "node:test";

import { DEFAULT_CONFIG } from "../config.ts";
import { equal } from "../core/testing.ts";
import type { JevClient, JevQuestion, JevResponse } from "../data/jev.ts";
import type { Headline } from "../data/types.ts";
import type { DeepAnalysis, SourcedPoint } from "../engine/deep-analysis.ts";
import type { PageCheck } from "../engine/source-check.ts";
import { checkSources, type SourceCheckOptions } from "./check-sources.ts";

const config = { ai: DEFAULT_CONFIG.ai, deepAnalysis: DEFAULT_CONFIG.deepAnalysis, news: DEFAULT_CONFIG.news };

const point = (text: string, check: SourcedPoint["check"], source = `https://example.com/${encodeURIComponent(text)}`): SourcedPoint => ({
  text,
  source: check === "data" ? "data" : source,
  check,
});

function review(overrides: Partial<DeepAnalysis> = {}): DeepAnalysis {
  return {
    verdict: "supports_trade",
    conviction: 4,
    businessQuality: "strong",
    growthOutlook: "steady",
    valuation: "reasonable",
    catalysts: [point("Sales rose 45% to $1.2bn", "search", "https://news.example.com/sales")],
    risks: [],
    upcomingEvents: [],
    thesisBreakers: [],
    summary: "Supportive.",
    standout: true,
    searchQueries: ["q"],
    pagesFound: 1,
    unverifiedCount: 0,
    model: "claude-opus-5",
    costUsd: 0.1,
    webSearches: 1,
    analyzedAt: 1,
    ...overrides,
  };
}

const headline = (url: string | null, id: string | null = "story-1"): Headline => ({
  id,
  title: "HF Sinclair sets earnings date",
  source: "Business Wire",
  published: 1,
  relatedSymbols: ["NYSE:DINO"],
  url,
});

type Ask = { state: Record<string, unknown>; questions: Record<string, JevQuestion> };

/**
 * A Jev stand-in. A list answers each request with its next entry (the last one repeats);
 * a function answers from the request. An Error is thrown, anything else is returned as the probability.
 */
function fakeJev(answers: unknown[] | ((state: Record<string, unknown>) => unknown)): { client: Pick<JevClient, "systemOne">; asked: Ask[] } {
  const asked: Ask[] = [];
  const client: Pick<JevClient, "systemOne"> = {
    systemOne: async (state, questions): Promise<JevResponse> => {
      const request = state as Record<string, unknown>;
      asked.push({ state: request, questions });
      const next = typeof answers === "function" ? answers(request) : answers[Math.min(asked.length - 1, answers.length - 1)];
      if (next instanceof Error) throw next;
      return { model: "fake", answers: { pageSupportsClaim: { type: "noul", noul: next as number } }, usage: { input_tokens: 10, output_tokens: 1 } };
    },
  };
  return { client, asked };
}

function setup(overrides: Partial<SourceCheckOptions> & { pages?: Record<string, string | null>; articles?: Record<string, string | Error | null> } = {}) {
  const logs: string[] = [];
  const fetched: string[] = [];
  const articleIds: string[] = [];
  const { pages = {}, articles = {}, ...rest } = overrides;
  const options: SourceCheckOptions = {
    company: "HF Sinclair",
    headlines: [],
    provider: {
      articleText: async (h) => {
        articleIds.push(h.id ?? "");
        const text = articles[h.id ?? ""] ?? null;
        if (text instanceof Error) throw text;
        return text;
      },
    },
    jev: fakeJev([0.9]).client,
    config,
    log: (m) => logs.push(m),
    fetchPage: async (url) => {
      fetched.push(url);
      return pages[url] ?? null;
    },
    ...rest,
  };
  return { options, logs, fetched, articleIds };
}

const PAGE = "HF Sinclair said net sales rose 45% to $1.2 billion in the quarter, helped by refining margins.";

describe("checkSources", () => {
  it("confirms a point whose page states it, with the figures found", async () => {
    const jev = fakeJev([0.9]);
    const { options, logs, fetched } = setup({ jev: jev.client, pages: { "https://news.example.com/sales": PAGE } });
    const result = await checkSources(review(), options);
    equal(result.catalysts[0]?.page, { status: "confirmed", probability: 0.9, missingFigures: [] });
    equal(result.unconfirmedCount, 0);
    equal(result.standout, true);
    equal(fetched, ["https://news.example.com/sales"]);
    equal(logs, ["Checked Claude's sources: 1 confirmed, 0 not confirmed, 0 unclear, 0 unreadable"]);
  });

  it("holds each AI's review to its own \"Strong\" setting, and names it", async () => {
    const strict = { ...config, ai: { ...config.ai, codex: { ...config.ai.codex, standoutMinConviction: 5 } } };
    const { options, logs } = setup({ config: strict, pages: { "https://news.example.com/sales": PAGE } });
    equal([(await checkSources(review(), options)).standout, (await checkSources(review({ ai: "codex" }), options)).standout], [true, false]);
    equal(logs[1]?.startsWith("Checked Codex's sources"), true);
  });

  it("asks Jev about the event only: the claim's figures are masked and the question is the page question", async () => {
    const jev = fakeJev([0.9]);
    const { options } = setup({ jev: jev.client, pages: { "https://news.example.com/sales": PAGE } });
    await checkSources(review(), options);
    equal(jev.asked.length, 1);
    equal(jev.asked[0]?.state, { company: "HF Sinclair", claim: "Sales rose [number] to [number]", page: PAGE });
    equal(Object.keys(jev.asked[0]?.questions ?? {}), ["pageSupportsClaim"]);
    equal(/\d/.test(String(jev.asked[0]?.state.claim)), false);
  });

  it("leaves a point unclear when its figure is not on the page, however sure Jev is", async () => {
    const jev = fakeJev([0.99]);
    const wrong = "HF Sinclair said net sales rose 12% to $1.2 billion in the quarter.";
    const { options } = setup({ jev: jev.client, pages: { "https://news.example.com/sales": wrong } });
    const result = await checkSources(review(), options);
    equal(result.catalysts[0]?.page, { status: "unclear", probability: 0.99, missingFigures: ["45"] });
    equal(result.unconfirmedCount, 0);
  });

  it("rejects a point Jev finds the page does not state, and leaves a doubtful one unclear", async () => {
    const pages = { "https://news.example.com/sales": PAGE };
    const rejected = await checkSources(review(), setup({ jev: fakeJev([0.1]).client, pages }).options);
    equal(rejected.catalysts[0]?.page?.status, "not-confirmed");
    equal(rejected.unconfirmedCount, 1);
    const doubtful = await checkSources(review(), setup({ jev: fakeJev([0.5]).client, pages }).options);
    equal(doubtful.catalysts[0]?.page?.status, "unclear");
    equal(doubtful.unconfirmedCount, 0);
    equal(doubtful.standout, true);
  });

  it("reads a headline's page through the provider, matching the headline by normalised URL", async () => {
    const r = review({ catalysts: [point("Earnings date set", "headline", "https://www.businesswire.com/news/dino")] });
    const { options, fetched, articleIds } = setup({
      headlines: [headline("http://www.businesswire.com/news/dino/#top", "story-9")],
      articles: { "story-9": "HF Sinclair will release third quarter results soon." },
    });
    const result = await checkSources(r, options);
    equal(result.catalysts[0]?.page?.status, "confirmed");
    equal(articleIds, ["story-9"]);
    equal(fetched, []);
  });

  it("marks a page it could not read as unreadable, which neither confirms nor rejects", async () => {
    const searched = await checkSources(review(), setup({ pages: {} }).options);
    equal(searched.catalysts[0]?.page, { status: "unreadable", probability: null, missingFigures: [] });
    equal(searched.unconfirmedCount, 0);

    const r = review({ catalysts: [point("Earnings date set", "headline", "https://www.businesswire.com/news/dino")] });
    const noText = setup({ headlines: [headline("https://www.businesswire.com/news/dino")], articles: { "story-1": null } });
    equal((await checkSources(r, noText.options)).catalysts[0]?.page?.status, "unreadable");
    const throws = setup({ headlines: [headline("https://www.businesswire.com/news/dino")], articles: { "story-1": new Error("HTTP 500") } });
    equal((await checkSources(r, throws.options)).catalysts[0]?.page?.status, "unreadable");
    const missing = setup({ headlines: [] });
    equal((await checkSources(r, missing.options)).catalysts[0]?.page?.status, "unreadable");
  });

  it("marks a fetch that throws as unreadable and says so in the log", async () => {
    const { options, logs } = setup({
      fetchPage: async () => {
        throw new Error("socket hang up");
      },
    });
    const result = await checkSources(review(), options);
    equal(result.catalysts[0]?.page?.status, "unreadable");
    equal(logs.some((l) => l.includes("socket hang up")), true);
  });

  it("without a Jev client reads nothing and leaves every page-backed point unchecked", async () => {
    const r = review({
      catalysts: [point("Contract win", "search"), point("Earnings date set", "headline", "https://www.businesswire.com/news/dino")],
      risks: [point("Stretched valuation", "data"), point("Remembered lawsuit", "unverified")],
      unverifiedCount: 1,
    });
    const { options, logs, fetched, articleIds } = setup({ jev: null, headlines: [headline("https://www.businesswire.com/news/dino")] });
    const result = await checkSources(r, options);
    const unchecked: PageCheck = { status: "unchecked", probability: null, missingFigures: [] };
    equal(result.catalysts.map((p) => p.page), [unchecked, unchecked]);
    equal(result.risks.map((p) => p.page), [undefined, undefined]);
    equal(result.unconfirmedCount, 0);
    equal([fetched, articleIds], [[], []]);
    equal(logs.length, 1);
    equal(logs[0]?.startsWith("Jev is off"), true);
  });

  it("leaves data and unverified points alone and does not fetch for them", async () => {
    const r = review({
      catalysts: [point("Growth is fast", "data"), point("Remembered lawsuit", "unverified", "https://never.example.com/seen")],
      unverifiedCount: 1,
    });
    const { options, logs, fetched } = setup();
    const result = await checkSources(r, options);
    equal(result.catalysts.map((p) => p.page), [undefined, undefined]);
    equal(fetched, []);
    equal(logs, []);
  });

  it("asks once per piece of a long page and takes the highest answer", async () => {
    const long = Array.from({ length: 5 }, (_, i) => `Section ${i} ${"word ".repeat(1500)}`).join("\n");
    const jev = fakeJev([0.1, 0.8, 0.2]);
    const { options } = setup({ jev: jev.client, pages: { "https://news.example.com/sales": `${long}\nNet sales rose 45% to $1.2 billion.` } });
    const result = await checkSources(review(), options);
    equal(jev.asked.length, DEFAULT_CONFIG.deepAnalysis.pageMaxChunks);
    equal(new Set(jev.asked.map((a) => a.state.page)).size, DEFAULT_CONFIG.deepAnalysis.pageMaxChunks);
    equal(jev.asked.every((a) => String(a.state.page).length <= DEFAULT_CONFIG.news.maxArticleChars), true);
    // The figures sit on the page's last line, beyond the pieces Jev reads; they are checked against the whole page.
    equal(result.catalysts[0]?.page, { status: "confirmed", probability: 0.8, missingFigures: [] });
  });

  it("goes on with the pieces Jev did answer, and leaves the point unchecked if it answered none", async () => {
    const long = `${"alpha ".repeat(1500)}\n${"beta ".repeat(1500)}\nNet sales rose 45% to $1.2 billion.`;
    const pages = { "https://news.example.com/sales": long };
    const some = await checkSources(review(), setup({ jev: fakeJev([new Error("HTTP 503"), 0.9]).client, pages }).options);
    equal(some.catalysts[0]?.page?.status, "confirmed");
    const failing = setup({ jev: fakeJev([new Error("HTTP 503")]).client, pages });
    const none = await checkSources(review(), failing.options);
    equal(none.catalysts[0]?.page, { status: "unchecked", probability: null, missingFigures: [] });
    equal(none.unconfirmedCount, 0);
    equal(failing.logs.some((l) => l.includes("HTTP 503")), true);
  });

  it("treats an unusable Jev answer as no answer", async () => {
    for (const bad of [undefined, 1.5, -0.1, Number.NaN, "yes"]) {
      const result = await checkSources(review(), setup({ jev: fakeJev([bad]).client, pages: { "https://news.example.com/sales": PAGE } }).options);
      equal(result.catalysts[0]?.page?.status, "unchecked", String(bad));
    }
  });

  it("fetches a page cited twice only once but asks Jev about each point", async () => {
    const url = "https://news.example.com/story";
    const r = review({
      catalysts: [point("Sales rose 45%", "search", url)],
      risks: [point("Sales rose 45%, a risk to margins", "search", "http://news.example.com/story/")],
    });
    const jev = fakeJev([0.9]);
    const { options, fetched } = setup({ jev: jev.client, pages: { [url]: PAGE, "http://news.example.com/story/": PAGE } });
    const result = await checkSources(r, options);
    equal(fetched.length, 1);
    equal(jev.asked.length, 2);
    equal(result.catalysts[0]?.page?.status, "confirmed");
    equal(result.risks[0]?.page?.status, "confirmed");
  });

  it("reads at most the configured number of pages at the same time", async () => {
    const points = Array.from({ length: 9 }, (_, i) => point(`Point ${i}`, "search", `https://example.com/p${i}`));
    let inFlight = 0;
    let peak = 0;
    const { options } = setup({
      fetchPage: async () => {
        inFlight += 1;
        peak = Math.max(peak, inFlight);
        await new Promise((resolve) => setTimeout(resolve, 5));
        inFlight -= 1;
        return "Point text with nothing else";
      },
    });
    await checkSources(review({ catalysts: points }), options);
    equal(peak, DEFAULT_CONFIG.deepAnalysis.pageConcurrency);
    const narrow = setup({ config: { ...config, deepAnalysis: { ...config.deepAnalysis, pageConcurrency: 1 } } });
    peak = 0;
    narrow.options.fetchPage = async () => {
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 2));
      inFlight -= 1;
      return "Point text";
    };
    await checkSources(review({ catalysts: points }), narrow.options);
    equal(peak, 1);
  });

  it("counts every outcome in its one log line", async () => {
    const r = review({
      catalysts: [point("Sales rose 45%", "search", "https://example.com/a"), point("Margins widened", "search", "https://example.com/b")],
      risks: [point("Probe opened", "search", "https://example.com/c")],
      upcomingEvents: [point("Results due", "search", "https://example.com/d"), point("Roadshow", "search", "https://example.com/e")],
    });
    const jev = fakeJev((state) => (String(state.page).includes("margins") ? 0.1 : String(state.page).includes("probe") ? 0.5 : 0.9));
    const { options, logs } = setup({
      jev: jev.client,
      pages: { "https://example.com/a": "sales up 45 percent", "https://example.com/b": "margins", "https://example.com/c": "probe" },
    });
    await checkSources(r, options);
    equal(logs, ["Checked Claude's sources: 1 confirmed, 1 not confirmed, 1 unclear, 2 unreadable"]);
  });
});
