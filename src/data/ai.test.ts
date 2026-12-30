import { describe, it } from "node:test";

import { equal } from "../core/testing.ts";
import { aiList, aiOf, isAiName } from "./ai.ts";

describe("the AIs' names", () => {
  it("knows the two names and nothing an object inherits", () => {
    equal(["claude", "codex", "toString", "", null].map(isAiName), [true, true, false, false, false]);
  });
  it("takes an answer without a name as Claude's: it was saved before Codex was added", () => {
    equal([aiOf({}), aiOf({ ai: "codex" }), aiList(["claude", "codex"])], ["claude", "codex", "Claude and Codex"]);
  });
});
