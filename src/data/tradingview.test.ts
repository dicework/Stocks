import { describe, it } from "node:test";

import { closeTo, equal, isNull, throwsMatching } from "../core/testing.ts";
import { COMPANY_COLUMNS, forwardGrowthPct, isDailyBarComplete, SMALL_COMPANY_COLUMNS, storyText, toBars, toCloses, toCompanyFacts, toHeadlines, toSmallCompanyFacts, toQuote } from "./tradingview.ts";

const utc = (iso: string): number => Date.parse(iso);

describe("forwardGrowthPct", () => {
  it("measures estimate over actual", () => {
    // AMD on 2026-09-22: 7.630487 FY estimate over a 4.17 reported year.
    closeTo(forwardGrowthPct(7.630487, 4.17), (7.630487 / 4.17 - 1) * 100, 10);
    closeTo(forwardGrowthPct(125, 100), 25, 12);
  });

  it("reports a decline as negative growth", () => {
    closeTo(forwardGrowthPct(80, 100), -20, 12);
  });

  it("refuses a zero or negative base", () => {
    isNull(forwardGrowthPct(1.2, 0));
    isNull(forwardGrowthPct(1.2, -0.5));
  });

  it("propagates missing inputs as null", () => {
    isNull(forwardGrowthPct(null, 4));
    isNull(forwardGrowthPct(4, null));
  });
});

describe("isDailyBarComplete", () => {
  // TradingView stamps US daily bars at the 09:30 New York open.
  const summerBar = utc("2026-09-22T13:30:00Z"); // 09:30 EDT
  const winterBar = utc("2026-12-01T14:30:00Z"); // 09:30 EST

  it("treats today's bar as open during the session", () => {
    equal(isDailyBarComplete(summerBar, utc("2026-09-22T18:15:00Z")), false); // 14:15 EDT
  });

  it("waits for the settlement buffer after the 16:00 close", () => {
    equal(isDailyBarComplete(summerBar, utc("2026-09-22T20:10:00Z")), false); // 16:10 EDT
    equal(isDailyBarComplete(summerBar, utc("2026-09-22T20:20:00Z")), true); // 16:20 EDT
  });

  it("treats any earlier session as complete", () => {
    equal(isDailyBarComplete(utc("2026-09-21T13:30:00Z"), utc("2026-09-22T13:00:00Z")), true);
  });

  it("follows the New York clock through the switch to standard time", () => {
    equal(isDailyBarComplete(winterBar, utc("2026-12-01T21:14:00Z")), false); // 16:14 EST
    equal(isDailyBarComplete(winterBar, utc("2026-12-01T21:16:00Z")), true); // 16:16 EST
  });

  it("handles bars stamped at New York midnight", () => {
    const midnightBar = utc("2026-09-22T04:00:00Z"); // 00:00 EDT
    equal(isDailyBarComplete(midnightBar, utc("2026-09-22T15:00:00Z")), false); // 11:00 EDT
    equal(isDailyBarComplete(midnightBar, utc("2026-09-22T20:30:00Z")), true); // 16:30 EDT
  });
});

describe("toCloses", () => {
  const point = (iso: string, close: number) => ({ time: utc(iso) / 1000, open: close, close, max: close, min: close, volume: Number.NaN });
  const evening = utc("2026-12-24T03:00:00Z");

  it("accepts a missing volume and dates an evening open by the session it belongs to", () => {
    // Opened at 18:00 in New York on the 22nd: that is the session of the 23rd.
    equal(toCloses("DXY", [point("2026-12-22T23:00:00Z", 106), point("2026-12-21T23:00:00Z", 105)], evening), [{ date: "2026-12-22", close: 105 }, { date: "2026-12-23", close: 106 }]);
    // In summer the same open is 22:00 in London; a share's bar at the New York open keeps its day.
    equal(toCloses("X", [point("2026-06-21T22:00:00Z", 1), point("2026-06-23T13:30:00Z", 2)], evening).map((c) => c.date), ["2026-06-22", "2026-06-23"]);
  });

  it("leaves out the session in progress", () => {
    equal(toCloses("DXY", [point("2026-12-22T23:00:00Z", 106), point("2026-12-23T23:00:00Z", 107)], evening).map((c) => c.close), [106]);
  });

  it("refuses a close that is not a positive number", () => {
    throwsMatching(() => toCloses("OIL", [point("2026-06-22T22:00:00Z", -37)], evening), /no usable close on 2026-06-23/);
    throwsMatching(() => toCloses("OIL", [point("2026-06-22T22:00:00Z", Number.NaN)], evening), /no usable close/);
  });
});

describe("toBars", () => {
  const period = (iso: string, close: number, extra: Partial<{ open: number; max: number; min: number; volume: number }> = {}) => ({
    time: utc(iso) / 1000,
    open: extra.open ?? close,
    close,
    max: extra.max ?? close + 1,
    min: extra.min ?? close - 1,
    volume: extra.volume ?? 1_000,
  });
  const afterClose = utc("2026-09-22T21:00:00Z");
  const midSession = utc("2026-09-22T17:00:00Z");

  it("sorts oldest first and converts seconds to milliseconds", () => {
    const bars = toBars(
      "TEST",
      [period("2026-09-22T13:30:00Z", 12), period("2026-09-18T13:30:00Z", 10), period("2026-09-21T13:30:00Z", 11)],
      afterClose,
    );
    equal(
      bars.map((b) => b.close),
      [10, 11, 12],
    );
    equal(bars[0]?.time, utc("2026-09-18T13:30:00Z"));
  });

  it("maps max and min onto high and low", () => {
    const [bar] = toBars("TEST", [period("2026-09-21T13:30:00Z", 10, { max: 15, min: 8 })], afterClose);
    equal(bar?.high, 15);
    equal(bar?.low, 8);
  });

  it("drops the in-progress session bar", () => {
    const bars = toBars(
      "TEST",
      [period("2026-09-21T13:30:00Z", 11), period("2026-09-22T13:30:00Z", 12)],
      midSession,
    );
    equal(bars.length, 1);
    equal(bars[0]?.close, 11);
  });

  it("collapses duplicate timestamps", () => {
    const bars = toBars(
      "TEST",
      [period("2026-09-21T13:30:00Z", 11), period("2026-09-21T13:30:00Z", 11)],
      afterClose,
    );
    equal(bars.length, 1);
  });

  it("rejects a bar whose close sits outside its range", () => {
    throwsMatching(
      () => toBars("TEST", [period("2026-09-21T13:30:00Z", 20, { max: 15, min: 8 })], afterClose),
      /outside its high-low range/,
    );
  });

  it("rejects non-positive prices", () => {
    throwsMatching(
      () => toBars("TEST", [period("2026-09-21T13:30:00Z", 1, { min: 0, max: 2 })], afterClose),
      /non-positive price/,
    );
  });
});

describe("toHeadlines", () => {
  const item = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
    title: " HPE beats estimates ",
    provider: "zacks",
    source: "Zacks",
    published: 1_790_091_720,
    relatedSymbols: [{ symbol: "NYSE:HPE", logoid: "x" }, { symbol: "NASDAQ:SMCI" }],
    link: "https://example.com/story",
    storyPath: "/news/zacks:1-hpe/",
    ...overrides,
  });

  it("converts seconds to milliseconds and keeps the tagged symbols", () => {
    const [h] = toHeadlines([item({ id: "zacks:1" })]);
    equal(h?.id, "zacks:1");
    equal(h?.published, 1_790_091_720_000);
    equal(h?.title, "HPE beats estimates");
    equal(h?.source, "Zacks");
    equal(h?.relatedSymbols, ["NYSE:HPE", "NASDAQ:SMCI"]);
    equal(h?.url, "https://example.com/story");
  });

  it("falls back to the TradingView story page when there is no external link", () => {
    equal(toHeadlines([item({ link: undefined })])[0]?.url, "https://www.tradingview.com/news/zacks:1-hpe/");
    equal(toHeadlines([item({ link: undefined, storyPath: undefined })])[0]?.url, null);
  });

  it("skips items without a title or a time, and sorts newest first", () => {
    const out = toHeadlines([item({ title: "" }), item({ published: null }), item({ published: 1 }), item({ published: 5 }), "junk"]);
    equal(out.map((h) => h.published), [5000, 1000]);
    equal(toHeadlines(undefined), []);
  });
});

describe("storyText", () => {
  it("turns the story tree into paragraphs, keeping the text of symbols and links", () => {
    const ast = {
      type: "root",
      children: [
        { type: "p", children: ["By Kit Norton"] },
        { type: "p", children: ["Shares of ", { type: "symbol", params: { symbol: "NYSE:HPE", text: "HPE" } }, " fell 8.8% on Monday."] },
        { type: "p", children: [" Read ", { type: "url", params: { url: "https://x", text: "more" } }, ". "] },
      ],
    };
    equal(storyText(ast), "By Kit Norton\n\nShares of HPE fell 8.8% on Monday.\n\nRead more.\n\n");
    equal(storyText(undefined), "");
  });
});

describe("toSmallCompanyFacts", () => {
  const row = (values: Record<string, unknown>): unknown[] => [...COMPANY_COLUMNS, ...SMALL_COMPANY_COLUMNS].map((c) => values[c] ?? null);

  it("reads its own columns after the company ones, and turns shares traded into dollars", () => {
    const f = toSmallCompanyFacts("NYSE:YOU", row({ close: 54, market_cap_basic: 7e9, total_assets_fq: 1.2e9, average_volume_90d_calc: 2e6, SMA200: 51, "Perf.Y": 48 }), 5);
    equal([f.symbol, f.price, f.marketCap, f.totalAssets, f.avgDollarVolume, f.sma200, f.yearReturnPct], ["YOU", 54, 7e9, 1.2e9, 1.08e8, 51, 48]);
    isNull(toSmallCompanyFacts("NYSE:YOU", row({ average_volume_90d_calc: 2e6 }), 5).avgDollarVolume);
  });
});

describe("toCompanyFacts", () => {
  const row = (values: Partial<Record<(typeof COMPANY_COLUMNS)[number], unknown>>): unknown[] => COMPANY_COLUMNS.map((c) => values[c] ?? null);
  const facts = (values: Parameters<typeof row>[0]) => toCompanyFacts("NASDAQ:GROW", row(values), 5);
  // Newest first: 150 against 100 a year before, and 130 against 104 the quarter before that.
  const quarters = [150, 130, 120, 110, 100, 104, 90];

  it("reads growth, the quarter before it, and dates in seconds", () => {
    const f = facts({ total_revenue_yoy_growth_fq: 50, total_revenue_fq_h: quarters, total_revenue_ttm: 510, earnings_release_next_date: 1_800_000_000 });
    equal([f.symbol, f.salesGrowthQuarterPct, f.revenueTtm, f.earningsDate], ["GROW", 50, 510, 1_800_000_000_000]);
    closeTo(f.salesGrowthPriorQuarterPct ?? 0, 25, 9);
  });

  it("works the figures out from the quarters when the provider has not", () => {
    const f = facts({ total_revenue_fq_h: quarters });
    closeTo(f.salesGrowthQuarterPct ?? 0, 50, 9);
    equal(f.revenueTtm, 510);
  });

  it("takes the larger of the yearly and the last quarter's new shares", () => {
    const growth = (year: number | null, quarter: number | null) => facts({ share_buyback_ratio_fy: year, share_buyback_ratio_fq: quarter }).shareCountGrowthPct;
    // Andersen, listed for a year: no year before, 38% more shares in one quarter.
    equal([growth(0, -38), growth(-6, 2), growth(4, 1), growth(-6, null), growth(null, -2)], [38, 6, -1, 6, null]);
  });

  it("does not trust a history that contradicts the reported growth", () => {
    isNull(facts({ total_revenue_yoy_growth_fq: 12, total_revenue_fq_h: quarters }).salesGrowthPriorQuarterPct);
    isNull(facts({ total_revenue_yoy_growth_fq: 50 }).salesGrowthPriorQuarterPct);
    isNull(facts({ total_revenue_fq_h: [150, 130, 120, 110, 0, 0] }).salesGrowthQuarterPct);
  });

  it("turns the provider's buybacks into share count growth", () => {
    equal(facts({ share_buyback_ratio_fy: -63.39 }).shareCountGrowthPct, 63.39);
    equal(facts({ share_buyback_ratio_fy: 0.71 }).shareCountGrowthPct, -0.71);
    isNull(facts({}).shareCountGrowthPct);
  });
});

describe("toQuote", () => {
  const row = ["Eli Lilly and Company", 1350.39, 1342, 1338.61, 1798554600, "market"];

  it("reads the current price and whether the market was open", () => {
    equal(toQuote("NYSE:LLY", row), { name: "Eli Lilly and Company", price: 1350.39, open: 1342, low: 1338.61, time: 1798554600000, trading: true });
    equal(toQuote("NYSE:LLY", [...row.slice(0, 5), "pre_market"]).trading, false);
    equal(toQuote("NYSE:LLY", [...row.slice(0, 5), null]).trading, false);
  });

  it("refuses a price that is missing or does not fit the day", () => {
    throwsMatching(() => toQuote("NYSE:LLY", ["Eli Lilly", null, 1342, 1338.61, 1798554600, "market"]), /could not be read/);
    throwsMatching(() => toQuote("NYSE:LLY", ["Eli Lilly", 1300, 1342, 1338.61, 1798554600, "market"]), /could not be read/);
  });
});
