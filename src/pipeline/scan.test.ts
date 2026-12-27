import { describe, it } from "node:test";

import { type AppConfig, DEFAULT_CONFIG } from "../config.ts";
import type { Bar } from "../core/indicators.ts";
import { equal, greaterThan, lessThan } from "../core/testing.ts";
import type { JevClient, JevQuestion, JevResponse } from "../data/jev.ts";
import type { BrokerSymbol } from "../data/mt5.ts";
import type { Fundamentals, Headline, MarketDataProvider, ScreenCriteria } from "../data/types.ts";
import { brokerIndex } from "../engine/broker.ts";
import { mapLimit, marketState, newYorkDate, runScan } from "./scan.ts";

const DAY = 86_400_000;
const T0 = Date.UTC(2025, 3, 1, 13, 30);
const NOW = T0 + 400 * DAY;

/** Deterministic uptrending bars that ease slightly at the end but stay above their 20-day average. */
function trendBars(seed: number, n = 400, drift = 0.002): Bar[] {
  let s = seed;
  const next = (): number => {
    s = (1_664_525 * s + 1_013_904_223) % 4_294_967_296;
    return s / 4_294_967_296;
  };
  const bars: Bar[] = [];
  let price = 40 + seed;
  for (let i = 0; i < n; i++) {
    const open = price;
    const late = i > n - 4 ? -0.001 : drift;
    price = price * (1 + late + (next() - 0.5) * 0.02);
    bars.push({
      time: T0 + i * DAY,
      open,
      high: Math.max(open, price) * (1 + next() * 0.008),
      low: Math.min(open, price) * (1 - next() * 0.008),
      close: price,
      volume: Math.round(3_000_000 + next() * 2_000_000),
    });
  }
  return bars;
}

function fundamentalsFor(symbol: string, overrides: Partial<Fundamentals> = {}): Fundamentals {
  return {
    symbol,
    providerSymbol: `NASDAQ:${symbol}`,
    isin: `US${symbol.padStart(9, "0")}0`,
    name: `${symbol} Inc`,
    exchange: "NASDAQ",
    sector: "Technology",
    industry: "Software",
    price: 100,
    marketCap: 20e9,
    avgVolume: 4e6,
    epsGrowthFwdPct: 40,
    salesGrowthFwdPct: 35,
    epsGrowthNext5YPct: null,
    salesGrowthNext5YPct: null,
    fiscalYearReported: "2025",
    epsGrowthTtmPct: 30,
    salesGrowthTtmPct: 30,
    grossMarginPct: 60,
    operatingMarginPct: 20,
    netMarginPct: 15,
    returnOnEquityPct: 20,
    debtToEquity: 0.3,
    freeCashFlow: 1e9,
    peRatio: 40,
    forwardPeRatio: 30,
    pegRatio: 1.2,
    priceTarget: null,
    earningsDate: NOW + 60 * DAY,
    reference: null,
    asOf: NOW,
    ...overrides,
  };
}

class FakeProvider implements MarketDataProvider {
  readonly name = "fake";
  readonly universe: Fundamentals[];
  readonly bars: Map<string, Bar[]>;
  readonly news: Map<string, Headline[]>;
  readonly articles: Map<string, string>;
  constructor(universe: Fundamentals[], bars: Map<string, Bar[]>, news = new Map<string, Headline[]>(), articles = new Map<string, string>()) {
    this.universe = universe;
    this.bars = bars;
    this.news = news;
    this.articles = articles;
  }
  async screen(_criteria: ScreenCriteria): Promise<Fundamentals[]> {
    return this.universe;
  }
  async fundamentals(symbols: string[]): Promise<Fundamentals[]> {
    return this.universe.filter((f) => symbols.includes(f.providerSymbol));
  }
  async fundamentalsByIsin(isins: string[]): Promise<Fundamentals[]> {
    return this.universe.filter((f) => f.isin !== null && isins.includes(f.isin));
  }
  async history(symbol: string, count: number): Promise<Bar[]> {
    const bars = this.bars.get(symbol);
    if (!bars) throw new Error(`no bars for ${symbol}`);
    return bars.slice(-count);
  }
  async headlines(symbol: string): Promise<Headline[]> {
    return this.news.get(symbol) ?? [];
  }
  async articleText(headline: Headline): Promise<string | null> {
    return headline.id === null ? null : this.articles.get(headline.id) ?? null;
  }
  async close(): Promise<void> {}
}

function universe(count: number): { provider: FakeProvider; symbols: string[] } {
  const symbols = Array.from({ length: count }, (_, i) => `S${i}`);
  const bars = new Map<string, Bar[]>([["AMEX:SPY", trendBars(999, 400, 0.0008)]]);
  for (const [i, symbol] of symbols.entries()) bars.set(`NASDAQ:${symbol}`, trendBars(i + 1));
  // Spread the fixture over many industries so the concentration limits do not
  // mask the position-count limit these tests exercise.
  const funds = symbols.map((s, i) => fundamentalsFor(s, { industry: `Industry ${i}`, sector: `Sector ${i % 10}` }));
  // Two names that must be rejected on fundamentals, and one with no price history.
  funds.push(fundamentalsFor("SLOW", { salesGrowthFwdPct: 5 }));
  funds.push(fundamentalsFor("NOEST", { epsGrowthFwdPct: null }));
  funds.push(fundamentalsFor("GHOST"));
  return { provider: new FakeProvider(funds, bars), symbols };
}

const portfolio = {
  equity: 10_000,
  currentHeatPct: 0,
  openPositions: 0,
  heldSymbols: new Set<string>(),
  openNotional: 0,
  industryCounts: new Map<string, number>(),
  sectorCounts: new Map<string, number>(),
};

describe("runScan", () => {
  it("runs the funnel end to end and accounts for every name", async () => {
    const { provider } = universe(30);
    const result = await runScan(DEFAULT_CONFIG, { provider, jev: null, portfolio: () => portfolio, now: () => NOW });

    equal(result.funnel.screened, 33);
    equal(result.funnel.passedFundamentals, 31);
    equal(result.rejected.map((r) => r.symbol).sort(), ["NOEST", "SLOW"]);
    equal(result.errors.some((e) => e.symbol === "GHOST" && e.stage === "history"), true);
    equal(result.funnel.analyzed, 30);
    equal(result.funnel.ready + result.funnel.watch + result.funnel.avoid, result.candidates.length);
    equal(result.market.regime, "healthy");
    equal(result.jevEnabled, false);
  });

  it("keeps the ready list affordable as a whole", async () => {
    const { provider } = universe(40);
    const config: AppConfig = { ...DEFAULT_CONFIG, risk: { ...DEFAULT_CONFIG.risk, maxOpenPositions: 3 } };
    const result = await runScan(config, { provider, jev: null, portfolio: () => portfolio, now: () => NOW });

    const ready = result.candidates.filter((c) => c.decision.status === "ready");
    // Guard against a vacuous pass: the fixture must produce more ready-quality ideas
    // than the limit allows, so the cap is actually exercised.
    const capped = result.candidates.filter((c) => c.decision.reasons[0]?.includes("position limit"));
    greaterThan(ready.length, 0);
    greaterThan(capped.length, 0);
    lessThan(ready.length, config.risk.maxOpenPositions + 1);
    const totalRisk = ready.reduce((acc, c) => acc + (c.decision.plan?.riskPct ?? 0), 0);
    lessThan(totalRisk, config.risk.maxPortfolioHeatPct + 1e-9);
  });

  it("allows at most one ready name per industry", async () => {
    const { provider } = universe(30);
    const sameIndustry = new FakeProvider(
      provider.universe.map((f) => ({ ...f, industry: "Oil Refining/Marketing" })),
      provider.bars,
    );
    const result = await runScan(DEFAULT_CONFIG, { provider: sameIndustry, jev: null, portfolio: () => portfolio, now: () => NOW });
    equal(result.candidates.filter((c) => c.decision.status === "ready").length, 1);
  });

  it("orders ready before watch before avoid", async () => {
    const { provider } = universe(30);
    const result = await runScan(DEFAULT_CONFIG, { provider, jev: null, portfolio: () => portfolio, now: () => NOW });
    const rank = { ready: 0, watch: 1, avoid: 2 };
    for (let i = 1; i < result.candidates.length; i++) {
      const prev = result.candidates[i - 1]!.decision.status;
      const cur = result.candidates[i]!.decision.status;
      equal(rank[prev] <= rank[cur], true);
    }
  });

  it("reports the last bar's New York date", async () => {
    const { provider } = universe(5);
    const result = await runScan(DEFAULT_CONFIG, { provider, jev: null, portfolio: () => portfolio, now: () => NOW });
    equal(result.asOfDate, newYorkDate(T0 + 399 * DAY));
  });

  it("records when it started, so settings saved while it ran count as newer", async () => {
    const { provider } = universe(5);
    let clock = NOW;
    const result = await runScan(DEFAULT_CONFIG, { provider, jev: null, portfolio: () => portfolio, now: () => clock++ });
    equal(result.startedAt, NOW);
    greaterThan(result.generatedAt, result.startedAt);
  });
});

/**
 * A Jev stand-in for full articles: an article mentioning an offering is a share
 * sale; titles are always clean. Counts how many articles it was asked about.
 */
function articleJev(): { client: JevClient; articleCalls: () => number } {
  let calls = 0;
  const client = {
    async systemOne(state: Record<string, unknown>, questions: Record<string, JevQuestion>): Promise<JevResponse> {
      const text = typeof state.article === "string" ? state.article : null;
      if (text !== null) calls += 1;
      const answers = Object.fromEntries(
        Object.keys(questions).map((id) => [id, { type: "noul" as const, noul: text !== null && id === "shareSale" && text.includes("offering") ? 0.92 : 0.05 }]),
      );
      return { model: "jev-test", answers, usage: { input_tokens: 100, output_tokens: 0 } };
    },
  };
  return { client: client as unknown as JevClient, articleCalls: () => calls };
}

/** A Jev stand-in that says yes to `yes` for every stock and records what it was shown. */
function fakeJev(yes: string[]): { client: JevClient; states: unknown[] } {
  const states: unknown[] = [];
  const client = {
    async systemOne(state: unknown, questions: Record<string, JevQuestion>): Promise<JevResponse> {
      states.push(state);
      const answers = Object.fromEntries(Object.keys(questions).map((id) => [id, { type: "noul" as const, noul: yes.includes(id) ? 0.9 : 0.05 }]));
      return { model: "jev-test", answers, usage: { input_tokens: 100, output_tokens: 0 } };
    },
  };
  return { client: client as unknown as JevClient, states };
}

describe("runScan full-article check", () => {
  it("finds an event only the article reveals, names the article, and reads each article once", async () => {
    const { provider, symbols } = universe(30);
    const news = new Map(symbols.map((s) => [`NASDAQ:${s}`, [{
      id: `story-${s}`,
      title: `Why is ${s} stock moving?`,
      source: "Test Wire",
      published: NOW - DAY,
      relatedSymbols: [`NASDAQ:${s}`],
      url: `https://example.com/${s}`,
    }]]));
    const articles = new Map(symbols.map((s) => [`story-${s}`, `${s} priced a secondary offering of 10M shares on Tuesday.`]));
    const withNews = new FakeProvider(provider.universe, provider.bars, news, articles);
    const cache = new Map();
    const jev = articleJev();

    const first = await runScan(DEFAULT_CONFIG, { provider: withNews, jev: jev.client, portfolio: () => portfolio, articleCache: cache, now: () => NOW });
    const checked = first.candidates.filter((c) => c.jev?.model);
    greaterThan(checked.length, 0);
    for (const c of checked) {
      equal(c.jev?.detected, ["shareSale"]);
      equal(c.jev?.evidence.shareSale?.[0]?.title, `Why is ${c.fundamentals.symbol} stock moving?`);
    }
    const read = jev.articleCalls();
    equal(read, checked.length);
    equal(cache.size, read);

    // The same articles on the next scan come from the cache: nothing is read or paid for twice.
    const second = await runScan(DEFAULT_CONFIG, { provider: withNews, jev: jev.client, portfolio: () => portfolio, articleCache: cache, now: () => NOW });
    equal(jev.articleCalls(), read);
    equal(second.candidates.filter((c) => c.jev?.flagged).length, checked.length);
  });

  it("reads titles only when full articles are switched off", async () => {
    const { provider, symbols } = universe(30);
    const news = new Map(symbols.map((s) => [`NASDAQ:${s}`, [{ id: `story-${s}`, title: `${s} update`, source: "Wire", published: NOW - DAY, relatedSymbols: [`NASDAQ:${s}`], url: null }]]));
    const articles = new Map(symbols.map((s) => [`story-${s}`, `${s} launched an offering.`]));
    const jev = articleJev();
    const config: AppConfig = { ...DEFAULT_CONFIG, news: { ...DEFAULT_CONFIG.news, readFullArticles: false } };
    const result = await runScan(config, { provider: new FakeProvider(provider.universe, provider.bars, news, articles), jev: jev.client, portfolio: () => portfolio, now: () => NOW });
    equal(jev.articleCalls(), 0);
    equal(result.candidates.some((c) => c.jev?.flagged), false);
  });
});

describe("runScan news check", () => {
  const takeover = (symbol: string): Headline => ({
    id: null,
    title: `${symbol} agrees to be acquired`,
    source: "Test Wire",
    published: NOW - DAY,
    relatedSymbols: [`NASDAQ:${symbol}`],
    url: null,
  });

  it("asks Jev only about stocks with recent headlines, and shows it only their titles", async () => {
    const { provider, symbols } = universe(30);
    const news = new Map(symbols.slice(0, 5).map((s) => [`NASDAQ:${s}`, [takeover(s)]]));
    const withNews = new FakeProvider(provider.universe, provider.bars, news);
    const jev = fakeJev([]);
    const result = await runScan(DEFAULT_CONFIG, { provider: withNews, jev: jev.client, portfolio: () => portfolio, now: () => NOW });

    const checked = result.candidates.filter((c) => c.jev !== null);
    greaterThan(checked.length, 0);
    equal(result.funnel.sentToJev, jev.states.length);
    for (const state of jev.states) equal(Object.keys(state as object).sort(), ["company", "headlines", "ticker"]);
    for (const c of checked) {
      equal(c.headlines !== null, true);
      equal(c.jev?.model === null, (c.headlines ?? []).length === 0);
    }
  });

  it("warns in shadow mode and holds the stock back once Jev may affect decisions", async () => {
    const { provider, symbols } = universe(30);
    const news = new Map(symbols.map((s) => [`NASDAQ:${s}`, [takeover(s)]]));
    const withNews = new FakeProvider(provider.universe, provider.bars, news);

    const shadow = await runScan(DEFAULT_CONFIG, { provider: withNews, jev: fakeJev(["takeoverAgreed"]).client, portfolio: () => portfolio, now: () => NOW });
    const shadowReady = shadow.candidates.filter((c) => c.decision.status === "ready");
    greaterThan(shadowReady.length, 0);
    for (const c of shadowReady) equal(c.decision.warnings.some((w) => w.includes("agreed takeover")), true);

    const live: AppConfig = { ...DEFAULT_CONFIG, funnel: { ...DEFAULT_CONFIG.funnel, jevAffectsRanking: true } };
    const gated = await runScan(live, { provider: withNews, jev: fakeJev(["takeoverAgreed"]).client, portfolio: () => portfolio, now: () => NOW });
    for (const symbol of shadowReady.map((c) => c.fundamentals.symbol)) {
      const c = gated.candidates.find((x) => x.fundamentals.symbol === symbol);
      equal(c?.decision.status, "watch");
      equal(c?.decision.reasons[0]?.includes("agreed takeover"), true);
    }
  });
});

describe("runScan for the correction list", () => {
  /**
   * A smooth climb (so no old swing high sits in the way), then eight 2.5% falls.
   * A `lastDay` above 1 swaps the final fall for a bounce: still in the correction, but not oversold, so no entry yet.
   */
  const corrected = (start: number, lastDay = 0.975): Bar[] => {
    const bars: Bar[] = [];
    let price = start;
    for (let i = 0; i < 400; i++) {
      const open = price;
      price = i < 392 ? price * 1.003 : price * (i === 399 ? lastDay : 0.975);
      bars.push({ time: T0 + i * DAY, open, high: Math.max(open, price) * 1.002, low: Math.min(open, price) * 0.998, close: price, volume: 4_000_000 });
    }
    return bars;
  };

  const setup = () => {
    const { provider, symbols } = universe(10);
    const falling = symbols.slice(0, 3);
    const bars = new Map(provider.bars);
    for (const [i, s] of falling.entries()) bars.set(`NASDAQ:${s}`, corrected(40 + i));
    const news = new Map(falling.map((s) => [
      `NASDAQ:${s}`,
      [{ id: null, title: `${s} shares slip with the sector`, source: "Test Wire", published: NOW - 2 * DAY, relatedSymbols: [`NASDAQ:${s}`], url: null }],
    ]));
    const asked: ScreenCriteria[] = [];
    class Recording extends FakeProvider {
      override async screen(criteria: ScreenCriteria): Promise<Fundamentals[]> {
        asked.push(criteria);
        return super.screen(criteria);
      }
    }
    return { provider: new Recording(provider.universe, bars, news), falling, asked };
  };
  const statusOf = (result: Awaited<ReturnType<typeof runScan>>, symbol: string) => result.candidates.find((x) => x.fundamentals.symbol === symbol)?.decision;

  it("screens for the long-term uptrend only and buys leaders deeply oversold in a correction once the news is clear", async () => {
    const { provider, falling, asked } = setup();
    const result = await runScan(DEFAULT_CONFIG, { provider, jev: fakeJev([]).client, portfolio: () => portfolio, now: () => NOW }, "dip");

    equal(result.strategy, "dip");
    equal(asked[0]?.requireAboveSma, [DEFAULT_CONFIG.technical.smaPeriods.slow]);
    for (const s of falling) {
      const c = result.candidates.find((x) => x.fundamentals.symbol === s);
      equal(c?.technical.setup.type, "dip");
      equal(c?.decision.status, "ready");
      equal(c?.decision.reasons[0]?.startsWith("Correction:"), true);
    }
    // The steady climbers are at most an ordinary pullback: not this list's business.
    equal(result.candidates.filter((c) => !falling.includes(c.fundamentals.symbol)).every((c) => c.decision.status !== "ready"), true);
  });

  it("does not buy a correction the news explains, nor one whose news was never checked, even with the momentum list in shadow mode", async () => {
    const shadow: AppConfig = { ...DEFAULT_CONFIG, funnel: { ...DEFAULT_CONFIG.funnel, jevAffectsRanking: false } };
    const { provider, falling } = setup();
    const badNews = await runScan(shadow, { provider, jev: fakeJev(["missOrGuidanceCut"]).client, portfolio: () => portfolio, now: () => NOW }, "dip");
    const unchecked = await runScan(shadow, { provider, jev: null, portfolio: () => portfolio, now: () => NOW }, "dip");
    for (const s of falling) {
      equal(statusOf(badNews, s)?.status, "watch");
      equal(statusOf(badNews, s)?.reasons[0]?.startsWith("Recent news reports an earnings miss or a forecast cut"), true);
      equal(statusOf(unchecked, s)?.status, "watch");
      equal(statusOf(unchecked, s)?.reasons[0], "Jev has not checked its news; read it before buying");
    }
  });

  describe("with room for only some news checks", () => {
    // S0 is still correcting (waiting for its trigger) and outscores S1, whose entry has triggered.
    const run = async (maxToJev: number) => {
      const { provider, symbols } = universe(2);
      const [waitingSymbol, buyableSymbol] = symbols as [string, string];
      const bars = new Map(provider.bars);
      bars.set(`NASDAQ:${waitingSymbol}`, corrected(40, 1.03));
      bars.set(`NASDAQ:${buyableSymbol}`, corrected(41));
      const news = new Map(symbols.map((s) => [
        `NASDAQ:${s}`,
        [{ id: null, title: `${s} shares slip with the sector`, source: "Test Wire", published: NOW - 2 * DAY, relatedSymbols: [`NASDAQ:${s}`], url: null }],
      ]));
      const config: AppConfig = { ...DEFAULT_CONFIG, funnel: { ...DEFAULT_CONFIG.funnel, maxToJev } };
      const result = await runScan(config, { provider: new FakeProvider(provider.universe, bars, news), jev: fakeJev([]).client, portfolio: () => portfolio, now: () => NOW }, "dip");
      const find = (symbol: string) => result.candidates.find((x) => x.fundamentals.symbol === symbol);
      return { waiting: find(waitingSymbol), buyable: find(buyableSymbol), result };
    };

    it("checks the news of a stock whose entry has triggered before one still waiting, though the waiting one scores higher", async () => {
      const { waiting, buyable, result } = await run(1);

      equal(waiting?.technical.setup.type, "correcting");
      equal(buyable?.technical.setup.type, "dip");
      greaterThan(waiting?.technical.score ?? 0, buyable?.technical.score ?? 0);
      equal(result.funnel.sentToJev, 1);
      equal(buyable?.headlines !== null && buyable?.jev !== null, true);
      equal(buyable?.decision.status, "ready");
      equal(waiting?.headlines, null);
      equal(waiting?.jev, null);
      equal(waiting?.decision.status, "watch");
    });

    it("still checks the waiting stocks when there are slots left over", async () => {
      const { waiting, buyable, result } = await run(2);

      equal(result.funnel.sentToJev, 2);
      equal(buyable?.jev !== null, true);
      equal(waiting?.jev !== null, true);
      equal(waiting?.headlines?.length, 1);
    });
  });
});

describe("runScan with a broker", () => {
  it("lets only shares the broker offers reach the lists, and says why the rest did not", async () => {
    const { provider, symbols } = universe(30);
    const offered = symbols.slice(0, 10);
    const listed = (symbol: string): BrokerSymbol => ({
      name: `${symbol}.CFD`,
      isin: `US${symbol.padStart(9, "0")}0`,
      description: symbol,
      path: "Stocks",
      currency: "USD",
      contractSize: 1,
      volumeMin: 0.1,
      volumeStep: 0.1,
      financingPctPerYear: 6,
      marginPct: 5,
    });
    const broker = brokerIndex({ time: 0, server: "Broker-Demo", company: "Broker Ltd", symbols: offered.map(listed) });
    const result = await runScan(DEFAULT_CONFIG, { provider, jev: null, portfolio: () => portfolio, broker, now: () => NOW });

    equal(result.candidates.every((c) => offered.includes(c.fundamentals.symbol)), true);
    equal(result.candidates.every((c) => c.broker?.name === `${c.fundamentals.symbol}.CFD`), true);
    const notOffered = result.rejected.filter((r) => r.failures.includes("Offered by your broker"));
    // Every screened name outside the ten offered, including the fixture's three extras.
    equal(notOffered.length, result.funnel.screened - offered.length);
    equal(result.account, { source: "settings" });
  });
});

describe("marketState", () => {
  it("is defensive below the average and healthy above it", () => {
    const up = trendBars(5, 300, 0.003);
    equal(marketState("SPY", up, 200).regime, "healthy");
    const down = trendBars(5, 300, -0.003);
    equal(marketState("SPY", down, 200).regime, "defensive");
    lessThan(marketState("SPY", down, 200).pctFromSma, 0);
  });
});

describe("mapLimit", () => {
  it("preserves order and never exceeds the limit", async () => {
    let inFlight = 0;
    let peak = 0;
    const out = await mapLimit([5, 1, 4, 2, 3], 2, async (x) => {
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      await new Promise((r) => setTimeout(r, x));
      inFlight -= 1;
      return x * 10;
    });
    equal(out, [50, 10, 40, 20, 30]);
    lessThan(peak, 3);
    greaterThan(peak, 1);
  });
});
