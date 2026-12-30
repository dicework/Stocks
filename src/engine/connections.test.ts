import { rejects } from "node:assert/strict";
import { describe, it } from "node:test";

import { equal } from "../core/testing.ts";
import type { AiAnswer, AiRequest } from "../data/ai.ts";
import { type ConnectionMap, findConnections, followedAs, newestConnections } from "./connections.ts";
import { facts } from "./trend-testing.ts";

const PAGE = "https://sec.example/10-k";
const link = (name: string, over: Record<string, unknown> = {}) => ({ name, ticker: "", text: `${name} matters.`, source: PAGE, ...over });
const OUTPUT = { in_short: "It sells chips to Big.", customers: [link("Big", { ticker: "big" })], suppliers: [] as unknown[], depends_on: [] as unknown[], competitors: [] as unknown[], scarce: [link("Electricity")] };

function find(output: unknown, asked: AiRequest[] = []): Promise<ConnectionMap> {
  const ask = async (request: AiRequest): Promise<AiAnswer> => {
    asked.push(request);
    return { output, model: "claude-opus-5-6", queries: ["Grow customers"], pages: [PAGE], listPriceUsd: 0.1 };
  };
  return findConnections({ ai: "codex", ask, model: "gpt-6.3-astra", effort: "medium", maxWebSearches: 4 }, { facts: facts(), theme: "Memory and storage", reviewDate: "2026-06-02" });
}

describe("findConnections", () => {
  it("keeps each kind apart, with its source", async () => {
    const asked: AiRequest[] = [];
    const map = await find(OUTPUT, asked);
    equal(map.links.customers, [{ name: "Big", ticker: "BIG", text: "Big matters.", source: PAGE, check: "search" }]);
    equal([map.links.scarce[0]?.name, map.links.scarce[0]?.ticker, map.links.suppliers, map.leftOut, map.inShort], ["Electricity", null, [], 0, "It sells chips to Big."]);
    equal([map.ai, asked[0]?.model], ["codex", "gpt-6.3-astra"]);
    equal([asked[0]?.maxWebSearches, asked[0]?.prompt.includes('"max_web_searches": 4')], [4, true]);
  });

  it("drops a connection whose page it never saw, or that only names the figures", async () => {
    const map = await find({ ...OUTPUT, customers: [link("Big", { source: "https://never-seen.example" })], competitors: [link("Rival", { source: "data" })] });
    equal([map.links.customers, map.links.competitors, map.leftOut, map.links.scarce.length], [[], [], 2, 1]);
  });

  it("drops the sentence as well when nothing was proven", async () => {
    const map = await find({ ...OUTPUT, customers: [link("Big", { source: "https://never-seen.example" })], scarce: [] });
    equal([map.inShort, map.leftOut], ["", 1]);
  });

  it("keeps the four most important of a kind", async () => {
    const map = await find({ ...OUTPUT, customers: ["A", "B", "C", "D", "E"].map((n) => link(n)) });
    equal([map.links.customers.map((l) => l.name), map.leftOut], [["A", "B", "C", "D"], 0]);
  });

  it("refuses an answer that is not in the agreed shape", async () => {
    await rejects(find({ ...OUTPUT, suppliers: undefined }), /suppliers must be an array/);
    await rejects(find({ ...OUTPUT, suppliers: [link("")] }), /needs a name/);
    await rejects(find({ ...OUTPUT, in_short: " " }), /in_short is empty/);
  });
});

describe("followedAs", () => {
  const known = [{ symbol: "NVDA", name: "NVIDIA Corporation" }, { symbol: "TSM", name: "Taiwan Semiconductor Manufacturing Co., Ltd." }, { symbol: "S", name: "SentinelOne, Inc." }];
  it("needs the ticker and the name to agree", () => {
    equal([followedAs({ name: "Nvidia", ticker: "NVDA" }, known), followedAs({ name: "TSMC", ticker: "TSM" }, known)], ["NVDA", "TSM"]);
    // Sprint once traded as S; a remembered ticker must not show SentinelOne's label.
    equal([followedAs({ name: "T-Mobile", ticker: "S" }, known), followedAs({ name: "Nvidia", ticker: null }, known), followedAs({ name: "Dell", ticker: "DELL" }, known)], [null, null, null]);
  });
});

describe("newestConnections", () => {
  it("takes the latest map of each company", () => {
    const map = (foundAt: number) => ({ foundAt }) as ConnectionMap;
    equal(newestConnections([{ symbol: "MU", map: map(2) }, { symbol: "MU", map: map(1) }, { symbol: "P", map: map(1) }]).get("MU")?.foundAt, 2);
  });
});
