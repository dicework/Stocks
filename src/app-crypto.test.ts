import { describe, it } from "node:test";

import { cryptoScanDue, readChoices, scanCrypto } from "./app-crypto.ts";
import { DEFAULT_CONFIG } from "./config.ts";
import { type CoinBar, DAY_MS } from "./core/coin-history.ts";
import { equal, notNull } from "./core/testing.ts";
import type { CoinListing, CryptoDataProvider } from "./data/types.ts";
import { coinOf, DAY0, wander } from "./engine/crypto-testing.ts";

const n = 500;
const last = DAY0 + n - 1;
/** Six hours into the day after the last finished one. */
const now = (last + 1) * DAY_MS + 6 * 3_600_000;

/** Finished candles and the running day's. */
const candles = (seed: number, count = n): CoinBar[] => [...coinOf("X", wander(n, seed, 0.001).slice(n - count), undefined, n - count).bars, { time: (last + 1) * DAY_MS, open: 1, high: 1, low: 1, close: 1, volume: 1, dollars: 1 }];

function fake(coins: Record<string, CoinBar[] | null>, over: Partial<CryptoDataProvider> = {}): CryptoDataProvider {
  const symbols = Object.keys(coins);
  const listing = (symbol: string): CoinListing => ({ symbol, name: `${symbol} coin`, price: 1, marketCap: 1e9, dollarVolume: 1e8, categories: [] });
  return {
    coinListings: async () => symbols.map(listing),
    usdtPairs: async () => new Map(symbols.map((s) => [s, true])),
    livePrices: async () => new Map(symbols.map((s) => [s, { price: 1, dayPct: 0 }])),
    coinCandles: async (symbol) => {
      const bars = coins[symbol];
      if (bars === null || bars === undefined) throw new Error("answered 500");
      return bars;
    },
    marketNumbers: async () => Promise.reject(new Error("not used")),
    mood: async () => Promise.reject(new Error("not used")),
    cryptoNews: async () => [],
    ...over,
  };
}
const many = (): Record<string, CoinBar[] | null> => Object.fromEntries(["BTC", ...Array.from({ length: 14 }, (_, i) => `C${i}`)].map((s, i) => [s, candles(i + 1)]));
const scan = (provider: CryptoDataProvider, favourites: string[] = []) => scanCrypto({ config: DEFAULT_CONFIG, provider, paper: null, favourites, now, log: () => undefined });
const failure = async (work: Promise<unknown>): Promise<string> => work.then(() => "", (e: Error) => e.message);

describe("The daily crypto scan", () => {
  it("judges the last finished day and never reads the running one", async () => {
    const r = await scan(fake(many()));
    equal(r.scan.day, last);
    equal([...r.histories.values()].every((h) => h.lastDay === last), true);
    equal(r.scan.steps.at(-1), { step: "a year of sound price history", left: 15 });
    equal(r.paper.startedDay, last);
  });

  it("keeps a young coin out of the strategies, and shows a favourite with the reason it is out", async () => {
    const r = await scan(fake({ ...many(), YOUNG: candles(40, 90) }), ["YOUNG", "NOWHERE"]);
    equal(notNull(r.scan.coins.find((c) => c.symbol === "YOUNG")).refused, "it has only 90 days of history");
    equal(notNull(r.scan.coins.find((c) => c.symbol === "NOWHERE")).refused, "it is too small, or its size is unknown");
    equal(r.scan.steps.at(-1)?.left, 15);
  });

  it("goes on without one unreadable coin and names it", async () => {
    const r = await scan(fake({ ...many(), C3: null }));
    equal(r.scan.problems, ["C3: answered 500"]);
    equal(notNull(r.scan.coins.find((c) => c.symbol === "C3")).refused, "its past prices could not be read");
  });

  it("stops instead of ranking half a market", async () => {
    equal(/could not be read/.test(await failure(scan(fake({ ...many(), C3: null, C4: null, C5: null })))), true);
    equal(/Bitcoin's close/.test(await failure(scan(fake({ ...many(), BTC: null })))), true);
    equal(/Bitcoin's close/.test(await failure(scan(fake({ ...many(), BTC: candles(1).slice(0, -2) })))), true);
    equal(/came back empty/.test(await failure(scan(fake(many(), { coinListings: async () => [] })))), true);
  });
});

describe("When to scan and what was chosen", () => {
  it("is due once a day, a few minutes after midnight UTC", () => {
    const midnight = (last + 1) * DAY_MS;
    equal(cryptoScanDue({ day: last - 1 }, midnight + 9 * 60_000, 10), false);
    equal(cryptoScanDue({ day: last - 1 }, midnight + 10 * 60_000, 10), true);
    equal(cryptoScanDue({ day: last }, midnight + 23 * 3_600_000, 10), false);
    equal(cryptoScanDue(null, midnight, 10), true);
  });

  it("falls back to the standard settings for anything it does not know", () => {
    const c = readChoices({ strategies: { btc1: { pair: "9/21", filter: "maybe" }, nonsense: {} }, favourites: ["SOL", "<b>", 5] });
    equal(c.strategies.btc1, { pair: "9/21", filter: "yes" });
    equal(Object.keys(c.strategies).length, 10);
    equal([c.useSwitch, c.favourites], [true, ["SOL"]]);
    equal(readChoices(null).favourites, ["ETH", "SOL"]);
  });
});
