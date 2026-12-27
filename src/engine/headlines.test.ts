import { describe, it } from "node:test";

import { equal } from "../core/testing.ts";
import type { Headline } from "../data/types.ts";
import { selectHeadlines } from "./headlines.ts";

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 8, 23, 12);
const CONFIG = { lookbackDays: 14, maxHeadlines: 3 };

const headline = (title: string, daysAgo: number, related: string[] = ["NYSE:HPE"]): Headline => ({
  id: null,
  title,
  source: "Test",
  published: NOW - daysAgo * DAY,
  relatedSymbols: related,
  url: null,
});

describe("selectHeadlines", () => {
  it("keeps only headlines inside the window, never ones from the future", () => {
    const out = selectHeadlines(
      [headline("today", 0), headline("edge", 14), headline("too old", 14.01), headline("future", -0.5)],
      "NYSE:HPE",
      NOW,
      CONFIG,
    );
    equal(out.map((h) => h.title), ["today", "edge"]);
  });

  it("drops stories not tagged with the stock and round-ups tagging many tickers", () => {
    const out = selectHeadlines(
      [
        headline("other stock", 1, ["NYSE:DELL"]),
        headline("deal", 1, ["NYSE:HPE", "NASDAQ:JNPR"]),
        headline("three to buy", 1, ["NYSE:HPE", "NYSE:DELL", "NASDAQ:SMCI"]),
      ],
      "NYSE:HPE",
      NOW,
      CONFIG,
    );
    equal(out.map((h) => h.title), ["deal"]);
  });

  it("removes duplicate titles, orders newest first and caps the count", () => {
    const out = selectHeadlines(
      [headline("b", 2), headline("A  story", 3), headline("a story", 1), headline("c", 4), headline("d", 5)],
      "NYSE:HPE",
      NOW,
      CONFIG,
    );
    equal(out.map((h) => h.title), ["a story", "b", "c"]);
  });
});
