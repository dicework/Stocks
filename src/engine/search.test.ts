import { describe, it } from "node:test";

import { readQuery } from "../core/search.ts";
import { equal, notNull } from "../core/testing.ts";
import { INDEXES } from "./indexes.ts";
import { findIndexes, type ListRow, listedCoins, mergeRows, outsideCoins, outsideStocks } from "./search.ts";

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

describe("The market indexes", () => {
  const found = (text: string): string[] => findIndexes(notNull(readQuery(text))).map((x) => x.symbol);
  const first = (text: string): unknown => { const [x] = findIndexes(notNull(readQuery(text))); return [x?.symbol, x?.fit]; };

  it("are found however people and brokers write them", () => {
    for (const text of ["S&P 500", "s&p500", "sp500", "sp 500", "US500", "us 500", "spx", "S&P 500 index"]) equal(found(text)[0], "SPX", text);
    for (const text of ["nasdaq 100", "NAS100", "us100", "ndx"]) equal(found(text)[0], "NDX", text);
    for (const text of ["dow jones", "us30", "djia"]) equal(found(text)[0], "DJI", text);
    for (const text of ["ger40", "dax", "Germany"]) equal(found(text)[0], "DAX", text);
    equal([found("nikkei")[0], found("jp225")[0], found("footsie")[0], found("russell")[0], found("asx")[0]], ["NI225", "NI225", "UKX", "RUT", "XJO"]);
  });

  it("say when exactly this one was typed", () => {
    equal([first("nasdaq"), first("us500"), first("DAX index")], [["IXIC", 0], ["SPX", 0], ["DAX", 0]]);
    equal([first("dow"), first("semiconductor"), first("japan")], [["DJI", 2], ["SOX", 2], ["NI225", 2]]);
  });

  it("stay out of the way of companies while a word is still short", () => {
    // On the way to Comcast, Intel, Indiana, Costco and UnitedHealth.
    for (const text of ["com", "in", "ind", "cos", "uni"]) equal(found(text), [], text);
    equal(found("composite").includes("IXIC"), true);
  });

  it("are all found by the word itself", () => {
    for (const text of ["index", "Indexes", "indices"]) equal(found(text).length, INDEXES.length, text);
  });

  it("have one short name and one chart each, and no name that belongs to two", () => {
    const twice = (list: string[]): string[] => list.filter((x, i) => list.indexOf(x) !== i);
    equal(twice(INDEXES.map((x) => x.symbol)), []);
    equal(twice(INDEXES.map((x) => x.chart)), []);
    equal(INDEXES.filter((x) => !/^[A-Z]+:[A-Z0-9]+$/.test(x.chart) || !x.about.endsWith(".")).map((x) => x.symbol), []);
    for (const x of INDEXES) for (const name of [x.symbol, x.name, ...x.also]) equal(findIndexes(notNull(readQuery(name))).filter((f) => f.fit === 0).length <= 1, true, name);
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
