import { describe, it } from "node:test";

import { findNamed, fitOf, isTyped, type Named, patternsFor, type Query, readQuery } from "./search.ts";
import { equal, isNull, notNull } from "./testing.ts";

const q = (text: string): Query => notNull(readQuery(text));
const fit = (text: string, symbol: string, name: string): number | null => fitOf({ symbol, name }, q(text));

describe("Reading what was typed", () => {
  it("ignores capitals, accents, punctuation and extra spaces", () => {
    equal(q("  Coca-Cola  CO. ").words, "coca cola co");
    equal(q("Nestlé").words, "nestle");
    equal(q("McDonald’s").words, "mcdonalds");
  });

  it("has nothing to search for without a letter or a digit", () => {
    for (const nothing of ["", "   ", "&?.*", "--"]) isNull(readQuery(nothing));
  });
});

describe("How well something fits", () => {
  it("puts the exact short name before a start, a start before a word, a word before the inside", () => {
    equal([fit("on", "ON", "ON Semiconductor"), fit("on", "ONON", "Holding AG"), fit("on", "XYZ", "First On Line"), fit("on", "XYZ", "Amazon"), fit("on", "XYZ", "Apple")], [0, 1, 2, 3, null]);
  });

  it("finds a short name however its share class is written", () => {
    for (const way of ["BRK.B", "brkb", "brk b", "BRK-B", "brk/b"]) equal(fit(way, "BRK.B", "Berkshire Hathaway"), 0);
    equal(fit("brk", "BRK.B", "Berkshire Hathaway"), 1);
  });

  it("does not take a name with a sign in it for a short name", () => {
    equal([fit("S&P", "SPGI", "S&P Global Inc."), fit("S&P", "SPOT", "Spotify")], [2, null]);
    equal(fit("AT&T", "T", "AT&T Inc."), 2);
    // Nor for letters that only meet where two words do.
    isNull(fit("S&P", "ARM", "ARM Holdings PLC"));
  });

  it("finds names written with other signs or spaces than typed", () => {
    equal(fit("mcdonalds", "MCD", "McDonald's Corporation"), 2);
    equal(fit("coca cola", "KO", "Coca-Cola Company (The)"), 2);
    equal(fit("jpmorgan", "JPM", "J P Morgan Chase & Co"), 2);
    equal(fit("jp morgan", "JPM", "JPMorgan Chase"), 2);
    equal(fit("force", "CRM", "Salesforce, Inc."), 3);
    isNull(fit("zzz", "KO", "Coca-Cola"));
    isNull(fit("coca", "MGHCF", "MINCO CAP CORP."));
  });

  it("knows when a short name or a whole name was typed", () => {
    const btc: Named = { symbol: "BTC", name: "Bitcoin" };
    equal(["btc", "Bitcoin", "bitcoi", "bitcoin cash"].map((text) => isTyped(btc, q(text))), [true, true, false, false]);
  });

  it("lists the best first and keeps the given order between equals", () => {
    const items: Named[] = [{ symbol: "BIG", name: "Big Solar" }, { symbol: "SOLV", name: "Solv" }, { symbol: "SOL", name: "Solana" }, { symbol: "SOON", name: "Soon" }, { symbol: "ABC", name: "Small Solar" }];
    equal(findNamed(items, q("sol")).map((x) => [x.symbol, x.fit]), [["SOL", 0], ["SOLV", 1], ["BIG", 2], ["ABC", 2]]);
  });
});

describe("The patterns sent to a data source", () => {
  const names: Named[] = [
    { symbol: "BRK.B", name: "Berkshire Hathaway Inc. New" },
    { symbol: "MCD", name: "McDonald's Corporation" },
    { symbol: "KO", name: "Coca-Cola Company (The)" },
    { symbol: "JPM", name: "J P Morgan Chase & Co" },
    { symbol: "SPGI", name: "S&P Global Inc." },
    { symbol: "T", name: "AT&T Inc." },
    { symbol: "CRM", name: "Salesforce, Inc." },
    { symbol: "TKO", name: "TKO Group Holdings, Inc." },
  ];

  it("let through everything that fits", () => {
    for (const text of ["brk b", "brkb", "mcdonalds", "mcdonald's", "mcd", "coca cola", "co", "jpmorgan", "j p", "s&p", "s&p glo", "at&t", "force", "ko", "inc", "holdings inc"]) {
      const query = q(text);
      const { ticker, anywhere } = patternsFor(query);
      const lets = (item: Named): boolean => new RegExp(ticker, "i").test(item.symbol) || new RegExp(anywhere, "i").test(item.symbol) || new RegExp(anywhere, "i").test(item.name);
      for (const item of names) if (fitOf(item, query) !== null) equal([text, item.symbol, lets(item)], [text, item.symbol, true]);
    }
  });

  it("carry no sign that was typed", () => {
    equal(patternsFor(q("a.*")), { ticker: "^a", anywhere: "a" });
    equal(patternsFor(q("(x|y)")), { ticker: "^x\\W?y", anywhere: "x\\W+y" });
  });
});
