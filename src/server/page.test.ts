import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

import { equal, notNull } from "../core/testing.ts";
import { SETTING_FIELDS } from "../settings/editable.ts";

const dashboard = fileURLToPath(new URL("../../dashboard/", import.meta.url));
const read = (file: string): string => readFileSync(join(dashboard, file), "utf8");

/** All that share the page. */
function scripts(): { html: string; all: string[] } {
  const html = read("index.html");
  const inline = notNull(/<script>([\s\S]*?)<\/script>/.exec(html)?.[1]);
  return { html, all: [read("crypto.js"), inline, read("search.js"), read("held.js")] };
}

describe("The page's scripts", () => {
  it("fit together: a name declared in two of them would stop the whole page", () => {
    const { html, all } = scripts();
    equal([...html.matchAll(/<script[^>]*>/g)].map((m) => m[0]), ['<script src="/crypto.js">', '<script src="/held.js">', "<script>", '<script src="/search.js">']);
    // They share one global scope in the browser, so they are compiled as one here.
    new vm.Script(all.join("\n"));
  });

  it("declare no function twice: the later one would silently replace the earlier", () => {
    const names = scripts().all.flatMap((code) => [...code.matchAll(/^(?:async )?function\*? (\w+)/gm)].map((m) => m[1] as string));
    equal(names.filter((name, i) => names.indexOf(name) !== i), []);
  });

  it("show every setting, in Settings or under its AI's button, and none twice", () => {
    const page = scripts().all[1] as string;
    const inSettings = [...notNull(/const all = \[(.*?)\];/.exec(page)?.[1]).matchAll(/"([^"]+)"/g)].map((m) => m[1] as string);
    const underButtons = [...page.matchAll(/^    settings: "(.+)",$/gm)].map((m) => m[1] as string);
    equal([...inSettings, ...underButtons].sort(), [...new Set(SETTING_FIELDS.map((f) => f.section))].sort());
  });

  it("find every part of the search field they use", () => {
    const { html, all } = scripts();
    const used = new Set([...(all[2] as string).matchAll(/\$\("([\w-]+)"\)/g)].map((m) => m[1] as string));
    equal([...used].filter((id) => id !== "found-say" && !html.includes(`id="${id}"`)), []);
  });
});
