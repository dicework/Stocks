import { describe, it } from "node:test";

import { equal } from "../core/testing.ts";
import { Kept } from "./crypto.ts";

describe("Keeping live figures", () => {
  it("asks again only after a while, and one question serves everyone waiting", async () => {
    let now = 0;
    let asked = 0;
    const kept = new Kept(async () => ++asked, () => now);
    const both = await Promise.all([kept.get(100), kept.get(100)]);
    equal(both.map((b) => b.value), [1, 1]);
    now = 99;
    equal((await kept.get(100)).value, 1);
    now = 100;
    equal((await kept.get(100)).value, 2);
  });

  it("keeps the last good figures with their age when the source fails, and does not hammer it", async () => {
    let now = 0;
    let asked = 0;
    const kept = new Kept(async () => {
      if (++asked > 1) throw new Error("down");
      return "good";
    }, () => now);
    await kept.get(10);
    now = 50;
    equal(await kept.get(10), { value: "good", at: 0, problem: "down" });
    now = 55;
    await kept.get(10);
    equal(asked, 2);
  });
});
