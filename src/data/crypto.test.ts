import { describe, it } from "node:test";

import { closeTo, equal, isNull, throwsMatching } from "../core/testing.ts";
import { CryptoData, isAboutCrypto, isReadable, toCoinBars, toCoinCodes, toListings, toLivePrices, toMarketNumbers, toMood, toPairs } from "./crypto.ts";
import type { Headline } from "./types.ts";

const DAY = 86_400_000;
const kline = (day: number, over: Partial<Record<number, unknown>> = {}): unknown[] => Object.assign([day * DAY, "10", "12", "9", "11", "5", day * DAY + DAY - 1, "55", 3, "0", "0", "0"], over);
const reply = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status });

describe("Reading Binance's answers", () => {
  it("reads candles with coins and dollars apart", () => {
    equal(toCoinBars([kline(100)]), [{ time: 100 * DAY, open: 10, high: 12, low: 9, close: 11, volume: 5, dollars: 55 }]);
  });

  it("drops candles that cannot be right", () => {
    equal(toCoinBars([kline(1, { 2: "10.5" }), kline(2, { 3: "0" }), kline(3, { 4: "x" }), kline(4, { 0: 4 * DAY + 5 })]).length, 0);
    throwsMatching(() => toCoinBars({ code: -1121 }), /unknown form/);
  });

  it("tells coins that still trade from those that stopped", () => {
    const pairs = toPairs({ symbols: [{ baseAsset: "BTC", quoteAsset: "USDT", status: "TRADING" }, { baseAsset: "FTT", quoteAsset: "USDT", status: "BREAK" }, { baseAsset: "ETH", quoteAsset: "BTC", status: "TRADING" }] });
    equal([...pairs], [["BTC", true], ["FTT", false]]);
    throwsMatching(() => toPairs({}), /empty/);
  });

  it("works out the change over a day", () => {
    const prices = toLivePrices([{ symbol: "BTCUSDT", lastPrice: "110", openPrice: "100" }, { symbol: "ETHBTC", lastPrice: "1", openPrice: "1" }, { symbol: "BADUSDT", lastPrice: "0", openPrice: "1" }]);
    equal([...prices.keys()], ["BTC"]);
    closeTo(prices.get("BTC")?.dayPct, 10);
  });

  it("asks for a long history page by page", async () => {
    const asked: string[] = [];
    const data = new CryptoData({
      fetch: async (url) => {
        asked.push(new URL(url).searchParams.get("startTime") as string);
        const from = Number(asked[asked.length - 1]) / DAY;
        return reply(Array.from({ length: from === 0 ? 1000 : 3 }, (_, i) => kline((from === 0 ? 1 : from) + i)));
      },
    });
    equal((await data.coinCandles("BTC", null)).length, 1003);
    equal(asked, ["0", String(1001 * DAY)]);
  });

  it("tries again when the server is busy, and not when it refuses", async () => {
    let calls = 0;
    const busy = new CryptoData({ pauseMs: 0, fetch: async () => (++calls < 3 ? reply({}, 503) : reply([kline(1)])) });
    equal((await busy.coinCandles("A", 5)).length, 1);
    equal(calls, 3);
    calls = 0;
    const refusing = new CryptoData({ pauseMs: 0, fetch: async () => (calls++, reply({}, 400)) });
    let message = "";
    await refusing.coinCandles("NOPE", 5).catch((e: Error) => (message = e.message));
    equal([calls, message], [1, "NOPE's prices: answered 400"]);
  });

  it("asks for at most 100 prices at once", async () => {
    const sizes: number[] = [];
    const data = new CryptoData({ fetch: async (url) => (sizes.push((JSON.parse(new URL(url).searchParams.get("symbols") as string) as string[]).length), reply([])) });
    await data.livePrices(Array.from({ length: 130 }, (_, i) => `C${i}`));
    equal(sizes, [100, 30]);
  });
});

describe("Reading the market's numbers", () => {
  it("keeps a missing figure apart from zero", () => {
    const [coin] = toListings({ data: [{ s: "X", d: ["sol", "", 59, null, 1e7, null] }, { s: "Y", d: [null] }] });
    equal(coin, { symbol: "SOL", name: "SOL", price: 59, marketCap: null, dollarVolume: 1e7, categories: [] });
  });

  it("gives the change of Bitcoin's share in points, not in percent of itself", () => {
    const m = toMarketNumbers({ data: [{ s: "CRYPTOCAP:BTC.D", d: [55, 10] }] });
    closeTo(m.bitcoinShareMonthPoints, 5);
    isNull(m.total);
  });

  it("reads the mood and refuses a made-up one", () => {
    equal(toMood({ data: [{ value: "10", value_classification: "Extreme Fear" }] }), { value: 10, label: "Extreme Fear" });
    for (const bad of [{}, { data: [] }, { data: [{ value: "140" }] }]) throwsMatching(() => toMood(bad), /without a value/);
  });

  it("leaves general market notes out of the crypto news", () => {
    const h = (title: string, source: string): Headline => ({ id: null, title, source, published: 0, relatedSymbols: [], url: null });
    equal(isAboutCrypto(h("Nikkei Falls 0.2%, Dragged by Chip Stocks", "Dow Jones Newswires")), false);
    equal(isAboutCrypto(h("North Korea stole virtual assets worth $6.9 billion", "Reuters")), true);
    equal(isAboutCrypto(h("Zcash and Monero pick different defenses", "Beincrypto")), true);
  });

  it("leaves out headlines in another script, not accents or a currency sign", () => {
    const h = (title: string): Headline => ({ id: null, title, source: "Binance News", published: 0, relatedSymbols: [], url: null });
    equal(isReadable(h("Thinking Machines私募市场永续合约上线")), false);
    equal(isReadable(h("Биткойн расте")), false);
    equal(isReadable(h("Société Générale’s €5 coin: +12% 🚀, β-test")), true);
  });

  it("names coins by their short name, not by TradingView's code, and leaves out what it does not know", async () => {
    const coins = { data: [{ s: "CRYPTO:TAOBUSD", d: ["TAO"] }, { s: "CRYPTO:BTCUSD", d: ["BTC"] }, { s: "CRYPTO:TAOUSD", d: ["TAO"] }] };
    equal([...toCoinCodes(coins)], [["CRYPTO:TAOBUSD", "TAO"], ["CRYPTO:BTCUSD", "BTC"]]);
    const story = (tags: string[]): unknown => ({ id: "1", title: "Crypto exploit", provider: "reuters", source: "Reuters", published: 1_700_000_000, relatedSymbols: tags.map((symbol) => ({ symbol })) });
    const items = [story(["CRYPTO:TAOBUSD", "CRYPTO:BTCUSD"]), story(["CRYPTO:TAOUSD", "NASDAQ:COIN"])];
    let listFails = true;
    const data = new CryptoData({ pauseMs: 0, fetch: async (url) => (url.includes("headlines") ? reply({ items }) : listFails ? reply({}, 404) : reply(coins)) });
    equal((await data.cryptoNews()).map((n) => n.relatedSymbols), [[], []]);
    listFails = false;
    equal((await data.cryptoNews()).map((n) => n.relatedSymbols), [["TAO", "BTC"], []]);
  });
});
