import { rejects } from "node:assert/strict";
import { describe, it } from "node:test";

import { equal } from "../core/testing.ts";
import type { AiName } from "../data/ai.ts";
import { askEach, askFirst } from "./ask-ais.ts";

const BOTH: Array<{ name: AiName }> = [{ name: "claude" }, { name: "codex" }];
const answer = (broken: readonly AiName[]) => async ({ name }: { name: AiName }): Promise<string> => {
  if (broken.includes(name)) throw new Error(`${name} is out`);
  return `from ${name}`;
};

describe("askEach", () => {
  it("keeps every answer, in order", async () => {
    equal(await askEach(BOTH, answer([])), { answers: ["from claude", "from codex"], failed: [] });
  });
  it("lets one answer stand when the other one fails, whichever it is", async () => {
    equal(await askEach(BOTH, answer(["codex"])), { answers: ["from claude"], failed: [{ ai: "codex", message: "codex is out" }] });
    equal(await askEach(BOTH, answer(["claude"])), { answers: ["from codex"], failed: [{ ai: "claude", message: "claude is out" }] });
  });
  it("fails when nobody answered, naming them when there are two", async () => {
    await rejects(askEach(BOTH, answer(["claude", "codex"])), /^Error: Claude: claude is out · Codex: codex is out$/);
    await rejects(askEach([{ name: "codex" }], answer(["codex"])), /^Error: codex is out$/);
    await rejects(askEach([], answer([])), /no AI/);
  });
});

describe("askFirst", () => {
  it("asks one, and the other one only when the first could not", async () => {
    const asked: AiName[] = [];
    const logs: string[] = [];
    const ask = (broken: readonly AiName[]) => (ai: { name: AiName }) => { asked.push(ai.name); return answer(broken)(ai); };
    equal([await askFirst(BOTH, ask([]), (m) => logs.push(m)), asked.splice(0), logs], ["from claude", ["claude"], []]);
    equal([await askFirst(BOTH, ask(["claude"]), (m) => logs.push(m)), asked, logs.length], ["from codex", ["claude", "codex"], 1]);
    await rejects(askFirst(BOTH, ask(["claude", "codex"]), () => {}), /Claude: .* · Codex: /);
  });
});
