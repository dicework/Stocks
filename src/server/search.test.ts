import { describe, it } from "node:test";

import { DEFAULT_CONFIG } from "../config.ts";
import { equal } from "../core/testing.ts";
import type { FoundCoin, FoundStock, NameSearchProvider } from "../data/types.ts";
import type { ListedStock } from "../engine/search.ts";
import { SearchService } from "./search.ts";

interface Row {
  symbol: string;
  onBinance?: boolean | null;
}
interface Reply {
  status: number;
  body: { results: Row[]; indexes: Row[]; sure: boolean; indexFirst: boolean; first: boolean; more: number; moreIndexes: number; askOutside: boolean; problem: string | null; error?: string };
}

const listed = (symbol: string, name: string): ListedStock => ({ symbol, name, places: [{ tab: "trends", status: "wait" }] });
const stock = (symbol: string, name: string): FoundStock => ({ symbol, name, providerSymbol: `NYSE:${symbol}`, exchange: "NYSE" });

function service(over: Partial<NameSearchProvider> = {}, stocks: ListedStock[] = [listed("COHR", "Coherent"), listed("CRWD", "CrowdStrike")]) {
  const clock = { now: 1_000_000 };
  const asked: string[] = [];
  const provider: NameSearchProvider = {
    stocks: async (q) => (asked.push(q.words), [stock("KO", "Coca-Cola Company (The)"), stock("COKE", "Coca-Cola Consolidated"), stock("COHR", "Coherent")]),
    coins: async (q): Promise<FoundCoin[]> => (asked.push(q.words), [{ symbol: "KAS", name: "Kaspa", providerSymbol: "CRYPTO:KASUSD", price: 0.02 }, { symbol: "KSM", name: "Kasama", providerSymbol: "CRYPTO:KSMUSD", price: 4 }]),
    usdtPrices: async () => new Map([["KSM", 4.01]]),
    ...over,
  };
  const search = new SearchService({ config: () => DEFAULT_CONFIG.search, stocks: () => stocks, coins: () => [{ symbol: "BTC", name: "Bitcoin", refused: null }], provider, now: () => clock.now });
  const read = (what: string, side: string, q: string): Promise<Reply> => search.read(what, new URLSearchParams({ side, q })) as Promise<Reply>;
  return { read, asked, clock };
}
const symbols = (r: Reply): string[] => r.body.results.map((x) => x.symbol);

describe("Searching our own lists", () => {
  it("never mixes stocks and coins, and asks nobody outside", async () => {
    const { read, asked } = service();
    equal(symbols(await read("", "stocks", "co")), ["COHR"]);
    equal(symbols(await read("", "crypto", "bit")), ["BTC"]);
    equal(symbols(await read("", "crypto", "cohr")), []);
    equal(asked, []);
  });

  it("keeps places free for the rest once two letters are typed, and says how many more fit", async () => {
    const many = Array.from({ length: 20 }, (_, i) => listed(`AB${i}`, `Company ${i}`));
    const { read } = service({}, many);
    const one = await read("", "stocks", "a"), two = await read("", "stocks", "ab");
    equal([one.body.results.length, one.body.more, one.body.askOutside], [8, 12, false]);
    equal([two.body.results.length, two.body.more, two.body.askOutside], [6, 14, true]);
  });

  it("refuses what cannot be a name", async () => {
    const { read, asked } = service();
    for (const bad of ["", "  ", "??", "a\u0000b", "<script>", "x".repeat(41)]) equal((await read("", "stocks", bad)).status, 400, bad);
    equal((await read("", "bonds", "ab")).status, 400);
    equal((await read("outside", "stocks", "a")).status, 400);
    equal((await read("nowhere", "stocks", "ab")).status, 404);
    equal(asked, []);
  });
});

describe("Searching the market indexes", () => {
  const indexes = (r: Reply): string[] => r.body.indexes.map((x) => x.symbol);

  it("answers at once on the Stocks side, and asks nobody outside", async () => {
    const { read, asked } = service();
    const sp = await read("", "stocks", "S&P 500");
    equal([indexes(sp), sp.body.sure, sp.body.indexFirst, symbols(sp)], [["SPX"], true, true, []]);
    equal([indexes(await read("", "crypto", "S&P 500")), indexes(await read("", "stocks", "s"))], [[], []]);
    equal(asked, []);
  });

  it("keeps to its places, says how many more fit, and leaves the rest to our own lists", async () => {
    const { read } = service({ stocks: async () => Array.from({ length: 30 }, (_, i) => stock(`SPA${i}`, `Spa ${i}`)) }, Array.from({ length: 20 }, (_, i) => listed(`SPB${i}`, `Company ${i}`)));
    const sp = await read("", "stocks", "sp");
    equal([indexes(sp).length + sp.body.results.length, sp.body.results.length + sp.body.more], [6, 20]);
    equal((await read("outside", "stocks", "sp")).body.results.length, 2);
    const all = await read("", "stocks", "index");
    equal([all.body.indexes.length, all.body.moreIndexes > 30], [3, true]);
  });

  it("marks what fits best: ours, unless only the index is exactly what was typed", async () => {
    const { read } = service({}, [listed("NDAQ", "Nasdaq, Inc."), listed("DAX", "Dax Holdings")]);
    equal([(await read("", "stocks", "nasd")).body.indexFirst, (await read("", "stocks", "nasdaq")).body.indexFirst, (await read("", "stocks", "dax")).body.indexFirst], [false, true, false]);
    // "nik" is only somewhere inside Technik.
    const weak = service({}, [listed("TNK", "Technik AG")]);
    equal((await weak.read("", "stocks", "nik")).body.indexFirst, true);
  });

  it("puts a company from outside first only when it fits better than the index", async () => {
    const { read } = service({ stocks: async () => [stock("DOW", "Dow Inc."), stock("SPGI", "S&P Global Inc.")] }, []);
    const dow = await read("", "stocks", "dow");
    equal([indexes(dow)[0], dow.body.sure, (await read("outside", "stocks", "dow")).body.first], ["DJI", false, true]);
    equal([(await read("outside", "stocks", "s&p")).body.first, (await read("outside", "stocks", "s&p 500")).body.first], [false, false]);
  });

  it("still answers when the wider search does not", async () => {
    const { read } = service({ stocks: async () => { throw new Error("down"); } });
    equal([indexes(await read("", "stocks", "nikkei")), (await read("outside", "stocks", "nikkei")).body.problem], [["NI225"], "down"]);
  });
});

describe("Searching outside our lists", () => {
  it("shows only what is not on them, within the places that are left", async () => {
    const { read } = service();
    equal(symbols(await read("outside", "stocks", "co")), ["COKE", "KO"]);
    const full = service({ stocks: async () => Array.from({ length: 30 }, (_, i) => stock(`CX${i}`, `Co ${i}`)) }, Array.from({ length: 20 }, (_, i) => listed(`CO${i}`, `Company ${i}`)));
    equal((await full.read("outside", "stocks", "co")).body.results.length, 2);
  });

  it("puts one of ours first, unless only the other has exactly the short name typed", async () => {
    const { read } = service({ coins: async () => [{ symbol: "BITCOIN", name: "HarryPotterObamaSonic10Inu", providerSymbol: "CRYPTO:BITCOINUSD", price: 0.03 }] });
    equal((await read("", "crypto", "bitcoin")).body.sure, true);
    equal((await read("outside", "crypto", "bitcoin")).body.first, false);
    equal([(await read("", "crypto", "bit")).body.sure, (await read("outside", "crypto", "bit")).body.first], [false, false]);
    // KO itself, though Shoko is on our lists.
    const ko = service({}, [listed("SHK", "Shoko")]);
    equal([(await ko.read("", "stocks", "ko")).body.sure, (await ko.read("outside", "stocks", "ko")).body.first], [false, true]);
    equal((await ko.read("outside", "stocks", "coca")).body.first, true);
  });

  it("asks once for the same letters, until the answer is old", async () => {
    const { read, asked, clock } = service();
    await Promise.all([read("outside", "stocks", "coca"), read("outside", "stocks", " COCA ")]);
    await read("outside", "crypto", "coca");
    equal(asked, ["coca", "coca"]);
    clock.now += 11 * 60_000;
    await read("outside", "stocks", "coca");
    equal(asked.length, 3);
  });

  it("answers with a sentence when the source fails, and tries again the next time", async () => {
    let calls = 0;
    const { read } = service({ stocks: async () => { if (++calls === 1) throw new Error("down"); return [stock("KO", "Coca-Cola")]; } });
    const first = await read("outside", "stocks", "coca");
    equal([first.status, first.body.results.length, first.body.problem], [200, 0, "down"]);
    equal(symbols(await read("outside", "stocks", "coca")), ["KO"]);
  });

  it("says which coins Binance has, and that it does not know when Binance is silent", async () => {
    const { read } = service();
    equal((await read("outside", "crypto", "kas")).body.results.map((x) => [x.symbol, x.onBinance]), [["KAS", false], ["KSM", true]]);
    let calls = 0;
    const silent = service({ usdtPrices: async () => { if (++calls === 1) throw new Error("down"); return new Map([["KSM", 4]]); } });
    equal((await silent.read("outside", "crypto", "kas")).body.results.map((x) => x.onBinance), [null, null]);
    silent.clock.now += 16_000;
    equal((await silent.read("outside", "crypto", "kas")).body.results.map((x) => x.onBinance), [false, true]);
  });
});
