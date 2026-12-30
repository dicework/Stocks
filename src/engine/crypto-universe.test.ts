import { describe, it } from "node:test";

import { DEFAULT_CONFIG } from "../config.ts";
import { type CoinBar, DAY_MS } from "../core/coin-history.ts";
import { closeTo, equal, greaterThan, isNull } from "../core/testing.ts";
import type { CoinListing } from "../data/types.ts";
import { scanCoins } from "./crypto-scanner.ts";
import { coinOf, DAY0, flat, steps, wander } from "./crypto-testing.ts";
import { historiesOf, historyProblem, isOrdinaryCoin, selectCoins } from "./crypto-universe.ts";

const listing = (symbol: string, over: Partial<CoinListing> = {}): CoinListing => ({ symbol, name: symbol, price: 1, marketCap: 1e9, dollarVolume: 1e8, categories: [], ...over });

describe("Choosing the coins", () => {
  it("gives every refused coin its reason and counts what is left", () => {
    const coins = [
      listing("GOOD"),
      listing("SMALL", { marketCap: 4e7 }),
      listing("QUIET", { dollarVolume: 9e6 }),
      listing("BLANK", { marketCap: null }),
      listing("USDC"),
      listing("NEWUSD", { categories: ["fiat-stablecoins"] }),
      listing("ELSEWHERE"),
      listing("TWIN", { price: 2 }),
    ];
    const prices = new Map(["GOOD", "SMALL", "QUIET", "BLANK", "USDC", "NEWUSD", "TWIN"].map((s) => [s, 1]));
    const u = selectCoins(coins, prices, DEFAULT_CONFIG.crypto);
    equal(u.passing.map((c) => c.symbol), ["GOOD"]);
    equal(u.steps.map((s) => s.left), [8, 6, 5, 3, 2, 1]);
    equal([...u.refused.keys()].sort(), ["BLANK", "ELSEWHERE", "NEWUSD", "QUIET", "SMALL", "TWIN", "USDC"]);
  });

  it("knows leveraged tokens from coins that only sound like them", () => {
    equal(["BTCUP", "ETHDOWN", "XRPBULL", "BEAR", "1INCHUP", "WBTC"].map(isOrdinaryCoin), [false, false, false, false, false, false]);
    equal(["JUP", "SYRUP", "BTC", "UNI", "SUSHI"].map(isOrdinaryCoin), [true, true, true, true, true]);
  });

  it("refuses short, stale and patchy histories", () => {
    const day = DAY0 + 399;
    isNull(historyProblem(coinOf("A", flat(400)), day, 365));
    equal(historyProblem(undefined, day, 365), "its past prices could not be read");
    equal(historyProblem(coinOf("A", flat(399)), day, 365)?.startsWith("it has no price for"), true);
    equal(historyProblem(coinOf("A", flat(100), undefined, 300), day, 365), "it has only 100 days of history");
    const patchy = historiesOf("A", coinOf("A", flat(400)).bars.filter((_, i) => i < 300 || i > 310))[0];
    equal(historyProblem(patchy, day, 365), "11 of its last 200 days are missing");
  });
});

describe("Coins that changed units or owners", () => {
  const candle = (day: number, price: number): CoinBar => ({ time: day * DAY_MS, open: price, high: price, low: price, close: price, volume: 8, dollars: 8 * price });

  it("converts the old candles of a known unit change", () => {
    const [coin, ...rest] = historiesOf("BNX", [candle(1, 50), candle(2, 52), candle(9, 0.53)]);
    equal(rest.length, 0);
    closeTo(coin?.closes[1], 0.52);
    closeTo(coin?.bars[1]?.volume, 800);
    closeTo(coin?.bars[1]?.dollars, 416);
  });

  it("splits a ticker that came back as another coin, and the new one keeps the name", () => {
    const parts = historiesOf("LUNA", [candle(1, 0.00005), candle(19, 9), candle(20, 8)]);
    equal(parts.map((p) => [p.symbol, p.bars.length]), [["LUNA (old)", 1], ["LUNA", 2]]);
  });

  it("keeps a real price jump without a pause, and a pause without a jump", () => {
    equal(historiesOf("A", [candle(1, 1), candle(2, 8), candle(30, 6)]).length, 1);
  });
});

describe("The scanner", () => {
  const weights = DEFAULT_CONFIG.crypto.weights;
  it("puts a coin that leads in everything at 100 and shows the facts behind it", () => {
    const n = 300;
    const day = DAY0 + n - 1;
    const best = coinOf("BEST", steps(n, 100, 3), (i) => ({ volume: i >= n - 7 ? 100 + (i - n + 8) * 50 : 100 }));
    const rows = scanCoins([coinOf("FLAT", steps(n, 100, 0.1)), best, coinOf("DROP", steps(n, 500, -1))], coinOf("BTC", flat(n)), day, weights);
    equal(rows.map((r) => r.symbol), ["BEST", "FLAT", "DROP"]);
    closeTo(rows[0]?.score, 100);
    equal(rows[2]?.parts.trend, 0);
    equal([rows[0]?.strongerThanBtc, rows[2]?.strongerThanBtc], [true, false]);
    greaterThan(rows[0]?.volumeRatio, 1);
  });

  it("leaves out a coin with too little history instead of guessing", () => {
    const n = 300;
    equal(scanCoins([coinOf("NEW", flat(60), undefined, n - 60), coinOf("OLD", wander(n, 3))], coinOf("BTC", flat(n)), DAY0 + n - 1, weights).map((r) => r.symbol), ["OLD"]);
  });
});
