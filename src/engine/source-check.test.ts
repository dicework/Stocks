import { describe, it } from "node:test";

import { DEFAULT_CONFIG, validateConfig } from "../config.ts";
import { equal, throwsMatching } from "../core/testing.ts";
import { validateQuestions } from "../data/jev.ts";
import {
  buildPageState,
  figuresIn,
  judgePage,
  maskFigures,
  missingFigures,
  PAGE_QUESTIONS,
  PAGE_SUPPORTS_CLAIM,
  pageChunks,
} from "./source-check.ts";

describe("figuresIn", () => {
  it("reads percentages, money, years and plain counts as digits", () => {
    equal(figuresIn("Revenue grew 45% to $1.2bn in 2026 across 443 stores"), ["45", "1.2", "2026", "443"]);
  });

  it("drops thousands separators and meaningless zeros so spellings of one figure agree", () => {
    equal(figuresIn("1,200 and 1200 and 1200.0 and $1,200.50 and 1200.5"), ["1200", "1200.5"]);
    equal(figuresIn("007 and 7"), ["7"]);
    equal(figuresIn("0.50 and .5"), ["0.5", "5"]);
  });

  it("ignores units and scale words, so 45% and 45 percent are the same figure", () => {
    equal(figuresIn("up 45%"), figuresIn("up 45 percent"));
    equal(figuresIn("$1.2bn"), figuresIn("$1.2 billion"));
  });

  it("keeps a figure with an attached unit suffix", () => {
    equal(figuresIn("$5m, 20k users, 3x faster, 25bps"), ["5", "20", "3", "25"]);
  });

  it("does not treat a number glued to letters as a figure, since a page may spell it out", () => {
    equal(figuresIn("Q3 results for FY2026 were 3rd best; 5G and 3D"), []);
  });

  it("takes only the year and day of an ISO date, since a page writes the month as a word", () => {
    equal(figuresIn("Q3 earnings on 2026-10-28"), ["2026", "28"]);
    equal(figuresIn("results on 2026-10-08"), ["2026", "8"]);
  });

  it("takes only the year of a slash date, whose day and month order is ambiguous", () => {
    equal(figuresIn("filed 10/29/2026"), ["2026"]);
  });

  it("lists each figure once, in order", () => {
    equal(figuresIn("12 then 5 then 12 again"), ["12", "5"]);
  });

  it("finds nothing in text without numbers", () => {
    equal(figuresIn("The company raised its forecast."), []);
  });
});

describe("missingFigures", () => {
  it("finds the claim's figures that the page never states", () => {
    equal(missingFigures("Sales rose 45% to $1.2bn", "Net sales increased 45% to $1.2 billion."), []);
    equal(missingFigures("Sales rose 45% to $1.2bn", "Net sales increased 12% to $1.2 billion."), ["45"]);
    equal(missingFigures("Sales rose 45% to $1.2bn", "Sales were flat."), ["45", "1.2"]);
  });

  it("matches thousands separators either way", () => {
    equal(missingFigures("About 1,200 jobs will go", "The company will cut 1200 jobs."), []);
    equal(missingFigures("About 1200 jobs will go", "The company will cut 1,200 jobs."), []);
    equal(missingFigures("About 1,200 jobs will go", "The company will cut 12,000 jobs."), ["1200"]);
  });

  it("matches decimals regardless of trailing zeros but not a rounded figure", () => {
    equal(missingFigures("EPS of $2.50", "Earnings per share were $2.5."), []);
    equal(missingFigures("Margin was 12%", "Margin was 12.4%."), ["12"]);
  });

  it("matches the day and year of an ISO date against a worded date", () => {
    equal(missingFigures("Q3 earnings on 2026-10-28", "Third-quarter results will be released on October 28, 2026."), []);
    equal(missingFigures("Q3 earnings on 2026-10-28", "Results will be released on October 29, 2026."), ["28"]);
  });

  it("finds figures anywhere on the page, even glued to letters or inside dates", () => {
    equal(missingFigures("Revenue of 3 and 29 and 2026", "Q3 revenue; Oct. 29; 10/29/2026"), []);
  });

  it("finds nothing missing from a claim with no figures", () => {
    equal(missingFigures("The company named a new CEO", "anything"), []);
  });
});

describe("maskFigures", () => {
  it("replaces every number with [number], with its currency sign, percent sign or unit", () => {
    equal(maskFigures("Revenue grew 45% to $1.2bn in 2026"), "Revenue grew [number] to [number] in [number]");
    equal(maskFigures("Cut 1,200 jobs, about 3.5% of staff"), "Cut [number] jobs, about [number] of staff");
  });

  it("masks dates whole and leaves the words around them", () => {
    equal(maskFigures("Q3 earnings on 2026-10-28 after the close"), "Q[number] earnings on [number] after the close");
    equal(maskFigures("filed 10/29/2026"), "filed [number]");
  });

  it("leaves a claim without numbers untouched", () => {
    equal(maskFigures("The FDA approved the drug"), "The FDA approved the drug");
  });

  it("leaves no digit behind, so Jev is never sent a figure from the claim", () => {
    const claim = "Sales up 45% to $1.2bn, 1,200 jobs cut, Q3 on 2026-10-28, 3rd round, 5G, 10/29/2026, 7.5x, 20k users";
    equal(/\d/.test(maskFigures(claim)), false);
  });
});

describe("pageChunks", () => {
  it("returns one piece for a short page", () => {
    equal(pageChunks("  Short page.  "), ["Short page."]);
  });

  it("returns nothing for a page with no text", () => {
    equal(pageChunks("   \n  "), []);
  });

  it("cuts at the length and stops after the maximum number of pieces", () => {
    const text = "a".repeat(25);
    equal(pageChunks(text, 10, 2), ["a".repeat(10), "a".repeat(10)]);
    equal(pageChunks(text, 10, 3), ["a".repeat(10), "a".repeat(10), "a".repeat(5)]);
  });

  it("prefers a line break, then a space, near the end of a piece", () => {
    const text = "alpha beta gamma\ndelta epsilon zeta";
    equal(pageChunks(text, 20, 5), ["alpha beta gamma", "delta epsilon zeta"]);
    equal(pageChunks("alpha beta gamma delta", 14, 5), ["alpha beta", "gamma delta"]);
  });

  it("loses no text between pieces", () => {
    const words = Array.from({ length: 200 }, (_, i) => `word${i}`);
    const text = words.join(" ");
    const pieces = pageChunks(text, 100, 100);
    equal(pieces.join(" "), text);
    equal(pieces.every((p) => p.length <= 100), true);
  });

  it("uses the 6000-character, 3-piece defaults", () => {
    const pieces = pageChunks("x".repeat(30_000));
    equal(pieces.map((p) => p.length), [6000, 6000, 6000]);
  });

  it("rejects limits that cannot work", () => {
    for (const [chars, count] of [[0, 3], [10, 0], [1.5, 3], [10, 2.5]] as const) {
      let threw = false;
      try {
        pageChunks("text", chars, count);
      } catch {
        threw = true;
      }
      equal(threw, true, `${chars}/${count}`);
    }
  });
});

describe("the page question", () => {
  it("is a valid Jev yes/no question about the page, the claim and the company", () => {
    validateQuestions(PAGE_QUESTIONS);
    equal(PAGE_SUPPORTS_CLAIM.type, "noul");
    equal(PAGE_SUPPORTS_CLAIM.instructions, "Does `page` state the fact that `claim` gives about `company`?");
    equal(PAGE_SUPPORTS_CLAIM.criteria.true.includes("[number]"), true);
    equal(PAGE_SUPPORTS_CLAIM.criteria.false.includes("only mentions the topic counts as no"), true);
  });

  it("is asked about the company, the claim with its numbers masked, and one piece of the page", () => {
    equal(buildPageState("HF Sinclair", "Sales rose 45%", "Net sales increased."), {
      company: "HF Sinclair",
      claim: "Sales rose [number]",
      page: "Net sales increased.",
    });
  });
});

describe("judgePage", () => {
  const thresholds = { confirmAt: 0.7, rejectBelow: 0.3 };

  it("is unchecked when Jev was not asked", () => {
    equal(judgePage(null, [], thresholds), { status: "unchecked", probability: null, missingFigures: [] });
  });

  it("is unreadable when there was no page text", () => {
    equal(judgePage([], [], thresholds), { status: "unreadable", probability: null, missingFigures: [] });
  });

  it("confirms from the confirm threshold, with no figure missing", () => {
    equal(judgePage([0.7], [], thresholds).status, "confirmed");
    equal(judgePage([0.95], [], thresholds).status, "confirmed");
    equal(judgePage([0.6999], [], thresholds).status, "unclear");
  });

  it("rejects below the reject threshold", () => {
    equal(judgePage([0.2999], [], thresholds).status, "not-confirmed");
    equal(judgePage([0], [], thresholds).status, "not-confirmed");
    equal(judgePage([0.3], [], thresholds).status, "unclear");
  });

  it("leaves what lies between the thresholds unclear", () => {
    equal(judgePage([0.5], [], thresholds).status, "unclear");
  });

  it("lets the most favourable piece of the page decide", () => {
    equal(judgePage([0.05, 0.9, 0.1], [], thresholds), { status: "confirmed", probability: 0.9, missingFigures: [] });
    equal(judgePage([0.05, 0.1], [], thresholds).probability, 0.1);
  });

  it("never confirms while a figure is missing, however sure Jev is, but leaves rejecting to Jev", () => {
    equal(judgePage([0.99], ["45"], thresholds), { status: "unclear", probability: 0.99, missingFigures: ["45"] });
    equal(judgePage([0.1], ["45"], thresholds).status, "not-confirmed");
    equal(judgePage([0.5], ["45", "1.2"], thresholds).missingFigures, ["45", "1.2"]);
  });

  it("follows whatever thresholds it is given", () => {
    equal(judgePage([0.5], [], { confirmAt: 0.5, rejectBelow: 0.1 }).status, "confirmed");
    equal(judgePage([0.5], [], { confirmAt: 0.9, rejectBelow: 0.6 }).status, "not-confirmed");
  });
});

describe("the page-check settings", () => {
  const withPage = (page: Partial<typeof DEFAULT_CONFIG.deepAnalysis>) => ({ ...DEFAULT_CONFIG, deepAnalysis: { ...DEFAULT_CONFIG.deepAnalysis, ...page } });

  it("start at 0.7 to confirm and 0.3 to reject, and are valid", () => {
    equal([DEFAULT_CONFIG.deepAnalysis.pageConfirmAt, DEFAULT_CONFIG.deepAnalysis.pageRejectBelow], [0.7, 0.3]);
    validateConfig(DEFAULT_CONFIG);
    validateConfig(withPage({ pageConfirmAt: 1, pageRejectBelow: 0.99 }));
  });

  it("need 0 < rejectBelow < confirmAt <= 1", () => {
    for (const page of [
      { pageRejectBelow: 0 },
      { pageRejectBelow: -0.1 },
      { pageRejectBelow: 0.7 },
      { pageRejectBelow: 0.8 },
      { pageConfirmAt: 1.01 },
      { pageConfirmAt: 0.3 },
      { pageConfirmAt: Number.NaN },
      { pageRejectBelow: Number.NaN },
    ]) {
      throwsMatching(() => validateConfig(withPage(page)), /pageRejectBelow must be above 0 and below deepAnalysis\.pageConfirmAt/);
    }
  });

  it("limit the pieces read per page and the pages read at once", () => {
    throwsMatching(() => validateConfig(withPage({ pageMaxChunks: 0 })), /pageMaxChunks/);
    throwsMatching(() => validateConfig(withPage({ pageMaxChunks: 2.5 })), /pageMaxChunks/);
    throwsMatching(() => validateConfig(withPage({ pageConcurrency: 0 })), /pageConcurrency/);
    throwsMatching(() => validateConfig(withPage({ pageConcurrency: 11 })), /pageConcurrency/);
  });
});
