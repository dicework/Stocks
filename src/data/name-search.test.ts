import { describe, it } from "node:test";

import { notNull, equal, throwsMatching } from "../core/testing.ts";
import { type Query, readQuery } from "../core/search.ts";
import { NameSearch, toFoundCoins, toFoundStocks, toUsdtPrices } from "./name-search.ts";

const reply = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status });
const q = (text: string): Query => notNull(readQuery(text));
const messageOf = (work: Promise<unknown>): Promise<string> => work.then(() => "", (e: Error) => e.message);

describe("Reading what was found", () => {
  it("lists each company once, the biggest first and the over-the-counter market last", () => {
    const starts = { data: [{ s: "NYSE:KO", d: ["KO", "Coca-Cola Company (The)", "NYSE", 4e11] }] };
    const inside = { data: [{ s: "OTC:TKOMF", d: ["TKOMF", "Tokio Marine Holdings, Inc.", "OTC", 9e11] }, { s: "NYSE:TKO", d: ["TKO", null, "NYSE", null] }, { s: "NYSE:KO", d: ["KO", "Coca-Cola Company (The)", "NYSE", 4e11] }] };
    equal(toFoundStocks([starts, inside]), [
      { symbol: "KO", providerSymbol: "NYSE:KO", name: "Coca-Cola Company (The)", exchange: "NYSE" },
      { symbol: "TKO", providerSymbol: "NYSE:TKO", name: "TKO", exchange: "NYSE" },
      { symbol: "TKOMF", providerSymbol: "OTC:TKOMF", name: "Tokio Marine Holdings, Inc.", exchange: "OTC" },
    ]);
  });

  it("gives a short name several coins share to the biggest", () => {
    const body = { data: [{ s: "CRYPTO:TAO2USD", d: ["tao", "Small Tao", 1, 5] }, { s: "CRYPTO:TAOBUSD", d: ["TAO", "Bittensor", 300, 3e9] }, { s: "X", d: [null, "", 1, 1] }] };
    equal(toFoundCoins([body]), [{ symbol: "TAO", providerSymbol: "CRYPTO:TAOBUSD", name: "Bittensor", price: 300 }]);
  });

  it("leaves out shares sold as a token, which are not coins", () => {
    const body = { data: [{ s: "CRYPTO:TSLAXUSD", d: ["TSLAX", "Tesla tokenized stock (xStock)", 1, 6e7] }, { s: "CRYPTO:TKXUSD", d: ["TKX", "Tokenize Xchange", 1, 5e7] }] };
    equal(toFoundCoins([body]).map((c) => c.symbol), ["TKX"]);
  });

  it("tells nothing found from an answer it cannot read", () => {
    equal(toFoundStocks([{ totalCount: 0, data: null }, { totalCount: 0, data: [] }]), []);
    for (const bad of [{}, null, { totalCount: 3, data: null }]) throwsMatching(() => toFoundStocks([bad]), /unknown form/);
  });

  it("keeps the prices against USDT only", () => {
    equal([...toUsdtPrices([{ symbol: "SOLUSDT", price: "60.5" }, { symbol: "ETHBTC", price: "0.03" }, { symbol: "BADUSDT", price: "0" }])], [["SOL", 60.5]]);
    throwsMatching(() => toUsdtPrices([]), /empty/);
  });
});

describe("Asking outside", () => {
  it("sends the typed letters and nothing else, never a sign that would change the pattern", async () => {
    const asked: { left: string; right: string }[] = [];
    const search = new NameSearch({
      fetch: async (_url, init) => {
        asked.push((JSON.parse(init?.body as string) as { filter: { left: string; right: string }[] }).filter[0] as { left: string; right: string });
        return reply({ totalCount: 0, data: [] });
      },
    });
    await search.stocks(q("a|.*b"));
    equal(asked.map(({ left, right }) => [left, right]), [["name", "^a\\W?b"], ["name,description", "a\\W+b"]]);
  });

  it("tries once more when the source is busy, and not when it refuses", async () => {
    let calls = 0;
    const busy = new NameSearch({ pauseMs: 0, fetch: async () => (++calls === 1 ? reply({}, 503) : reply([{ symbol: "SOLUSDT", price: "60" }])) });
    equal([...(await busy.usdtPrices())], [["SOL", 60]]);
    calls = 0;
    const refusing = new NameSearch({ pauseMs: 0, fetch: async () => (calls++, reply({}, 429)) });
    equal([await messageOf(refusing.usdtPrices()), calls], ["Binance's prices: answered 429", 1]);
    const down = new NameSearch({ pauseMs: 0, fetch: async () => { throw new Error("no connection"); } });
    equal(await messageOf(down.coins(q("sol"))), "The search for coins could not be read: no connection");
  });
});
