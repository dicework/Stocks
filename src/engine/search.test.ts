import { describe, it } from "node:test";

import { equal } from "../core/testing.ts";
import { type ListRow, listedCoins, mergeRows, outsideCoins, outsideStocks } from "./search.ts";

const row = (tab: ListRow["tab"], symbol: string, status: ListRow["status"], over: Partial<ListRow> = {}): ListRow => ({ tab, symbol, status, name: `${symbol} Inc.`, marketCap: 1e9, ...over });

describe("The stocks on our lists", () => {
  it("are one entry each, with every tab they are on and what that tab says", () => {
    const [nvda, ...rest] = mergeRows([row("gold", "NVDA", "passes"), row("dip", "NVDA", "watch"), row("trends", "NVDA", "wait"), row("trends", "IONQ", "pass", { marketCap: 1 })]);
    equal(nvda, { symbol: "NVDA", name: "NVDA Inc.", places: [{ tab: "trends", status: "wait" }, { tab: "dip", status: "watch" }, { tab: "gold", status: "passes" }] });
    equal(rest.map((r) => r.symbol), ["IONQ"]);
  });

  it("come biggest first, so the best known company leads", () => {
    equal(mergeRows([row("gold", "B", "passes", { marketCap: null }), row("gold", "A", "passes", { marketCap: null }), row("trends", "C", "buy", { marketCap: 5 })]).map((s) => s.symbol), ["C", "A", "B"]);
  });

  it("say what the scan says before saying it is a position, and take a missing name from another tab", () => {
    const [both, held] = mergeRows([row("momentum", "AAA", "ready", { name: null, marketCap: 2 }), row("momentum", "AAA", "mine", { name: null }), row("trends", "AAA", "hold", { name: "Triple A" }), row("dip", "ZZZ", "mine", { name: null, marketCap: null })]);
    equal(both, { symbol: "AAA", name: "Triple A", places: [{ tab: "trends", status: "hold" }, { tab: "momentum", status: "ready" }] });
    equal(held, { symbol: "ZZZ", name: "ZZZ", places: [{ tab: "dip", status: "mine" }] });
  });
});

describe("The coins of the last scan", () => {
  it("start with Bitcoin, which the altcoin list leaves out, and keep those the filters refused", () => {
    const coins = [{ symbol: "NEW", name: "Newcoin", marketCap: null, refused: "it has only 20 days of history" }, { symbol: "ETH", name: "Ethereum", marketCap: 3e11, refused: null }];
    equal(listedCoins(coins), [{ symbol: "BTC", name: "Bitcoin", refused: null }, { symbol: "ETH", name: "Ethereum", refused: null }, { symbol: "NEW", name: "Newcoin", refused: "it has only 20 days of history" }]);
  });
});

describe("What is found outside our lists", () => {
  it("leaves out what is on them, and gives no label", () => {
    const found = [{ symbol: "KO", providerSymbol: "NYSE:KO", name: "Coca-Cola", exchange: "NYSE" }, { symbol: "NVDA", providerSymbol: "NASDAQ:NVDA", name: "NVIDIA", exchange: "NASDAQ" }];
    equal(outsideStocks(found, [{ symbol: "NVDA", name: "NVIDIA" }]), [{ symbol: "KO", name: "Coca-Cola", exchange: "NYSE", chart: "NYSE:KO" }]);
  });

  it("offers a coin only when Binance has that coin, not another one with its short name", () => {
    const coin = (symbol: string, price: number | null) => ({ symbol, providerSymbol: `CRYPTO:${symbol}USD`, name: symbol, price });
    const prices = new Map([["ICX", 0.0084], ["ACT", 2]]);
    const found = [coin("ICX", 0.008), coin("ACT", 0.001), coin("KAS", 0.02), coin("BTC", 60_000), coin("NOP", null)];
    equal(outsideCoins(found, [{ symbol: "BTC", name: "Bitcoin" }], prices, 50).map((c) => [c.symbol, c.onBinance, c.chart]), [["ICX", true, "BINANCE:ICXUSDT"], ["ACT", false, "CRYPTO:ACTUSD"], ["KAS", false, "CRYPTO:KASUSD"], ["NOP", false, "CRYPTO:NOPUSD"]]);
  });

  it("says it does not know when Binance did not answer", () => {
    equal(outsideCoins([{ symbol: "ICX", providerSymbol: "CRYPTO:ICXUSD", name: "ICON", price: 1 }], [], null, 50).map((c) => c.onBinance), [null]);
  });
});
