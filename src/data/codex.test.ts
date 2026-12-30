import { rejects } from "node:assert/strict";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";

import { equal, isNull, throwsMatching } from "../core/testing.ts";
import type { AiRequest } from "./ai.ts";
import { askCodex, codexArguments, codexEnv, describeCodexSignIn, explainCodexError, findCodex, newCodexRun, readCodexEvent } from "./codex.ts";

describe("describeCodexSignIn", () => {
  // What Codex 0.174.0 prints.
  it("accepts a ChatGPT plan, also after a warning", () => {
    equal(describeCodexSignIn("", "WARNING: proceeding\nLogged in using ChatGPT\n"), "Signed in with your ChatGPT plan");
  });
  it("refuses a missing sign-in, an API key without repeating it, and an unknown answer", () => {
    throwsMatching(() => describeCodexSignIn("", "Not logged in\n"), /not signed in/);
    throwsMatching(() => describeCodexSignIn("", "Logged in using an API key - sk-proj-***ABCDE\n"), /^(?!.*ABCDE).*API key, not a ChatGPT plan/);
    throwsMatching(() => describeCodexSignIn("API key configured - sk-proj-***ABCDE\nAuthentication is checked when you send a request.\n", ""), /^(?!.*ABCDE).*API key, not a ChatGPT plan/);
    throwsMatching(() => describeCodexSignIn("", "something new"), /Update Codex/);
  });
});

describe("codexEnv", () => {
  it("drops every key that would win over the plan, and keeps where the login is", () => {
    equal(codexEnv({ OPENAI_API_KEY: "sk", CODEX_API_KEY: "sk", CODEX_ACCESS_TOKEN: "t", CODEX_HOME: "/h", PATH: "/x" }), { CODEX_HOME: "/h", PATH: "/x" });
  });
});

describe("findCodex", () => {
  const name = process.platform === "win32" ? "codex.exe" : "codex";
  it("looks on the PATH first, then where the installer puts it, and says so when there is none", () => {
    const onPath = join("/x", name);
    const installed = join("/local", "Programs", "OpenAI", "Codex", "bin", name);
    equal(findCodex({ PATH: "/x", LOCALAPPDATA: "/local" }, "/home/me", (p) => p === onPath || p === installed), onPath);
    equal(findCodex({ PATH: "/x", LOCALAPPDATA: "/local" }, "/home/me", (p) => p === installed), installed);
    isNull(findCodex({ PATH: "/x" }, "/home/me", () => false));
    isNull(findCodex({ PATH: "/x", CODEX_PATH: "/gone" }, "/home/me", (p) => p === onPath));
  });
});

// The events a real run sends, shortened (Codex 0.174.0).
const PLAN = { type: "item.completed", item: { id: "item_0", type: "agent_message", text: "I’ll check with one search." } };
const SEARCHING = { type: "item.started", item: { id: "item_1", type: "web_search", query: "", action: { type: "other" } } };
const SEARCHED = {
  type: "item.completed",
  item: {
    id: "item_1", type: "web_search", query: "Sandisk results", action: { type: "search", query: "Sandisk results" },
    results: [{ type: "text_result", url: "https://a.example/1", title: "a", snippet: "See https://made-up.example" }, { type: "text_result", url: "https://b.example/2", title: "b" }],
  },
};
const SERVICES = { type: "item.completed", item: { type: "mcp_tool_call", server: "codex", tool: "list_mcp_resources", status: "completed" } };
const ANSWER = { type: "item.completed", item: { id: "item_2", type: "agent_message", text: JSON.stringify({ summary: "Good quarter" }) } };
const DONE = { type: "turn.completed", usage: { input_tokens: 29120, output_tokens: 149 } };

function replay(...events: unknown[]) {
  const run = newCodexRun();
  for (const e of events) readCodexEvent(run, e);
  return run;
}

describe("readCodexEvent", () => {
  it("collects the searches, the pages they returned and the last thing it said", () => {
    const run = replay({ type: "thread.started" }, PLAN, SEARCHING, SEARCHED, SERVICES, ANSWER, DONE);
    // A page only named in a result's text was not returned by the search.
    equal([run.queries, run.pages], [["Sandisk results"], ["https://a.example/1", "https://b.example/2"]]);
    equal([run.lastMessage, run.finished, run.error], [JSON.stringify({ summary: "Good quarter" }), true, null]);
  });

  it("stops a run that uses this computer or a service of its owner", () => {
    for (const item of [{ type: "command_execution", command: "dir" }, { type: "file_change" }, { type: "mcp_tool_call", server: "mail", tool: "read" }]) {
      equal(/other than web search/.test(replay({ type: "item.started", item }).error ?? ""), true);
    }
  });

  it("gives up at once on a refused login, but not on a connection it is still retrying", () => {
    equal(/not signed in to a ChatGPT plan/.test(replay({ type: "error", message: "Reconnecting... 2/5 (unexpected status 401 Unauthorized)" }).error ?? ""), true);
    isNull(replay({ type: "error", message: "Reconnecting... 1/5 (stream closed)" }).error);
  });

  it("explains a failed run", () => {
    const failed = (message: string): string => replay({ type: "turn.failed", error: { message } }).error ?? "";
    equal(/does not offer the chosen model/.test(failed("The 'gpt-0' model is not supported when using Codex with a ChatGPT account.")), true);
    equal(/limit is used up/.test(failed("You've hit your usage limit. Try again at 3:00 PM.")), true);
    equal(/stopped with an error: something else/.test(failed("something else")), true);
    equal(/Update Codex/.test(explainCodexError("Error: Unknown feature flag: view_image")), true);
  });
});

const request: AiRequest = { system: 'Say "hi".\nTwo lines.', prompt: "What happened?", schema: { type: "object" }, model: "gpt-6.3-astra", effort: "low", maxWebSearches: 2 };

describe("codexArguments", () => {
  it("leaves web search and nothing that reaches this computer", () => {
    const args = codexArguments(request, "/s.json");
    const off = args.flatMap((a, i) => (args[i - 1] === "--disable" ? [a] : []));
    for (const tool of ["shell_tool", "unified_exec", "apps", "plugins", "browser_use", "computer_use"]) equal(off.includes(tool), true, tool);
    for (const flag of ["--ephemeral", "--ignore-user-config", "--ignore-rules"]) equal(args.includes(flag), true, flag);
    equal(args[args.indexOf("--sandbox") + 1], "read-only");
    equal([args.includes('approval_policy="never"'), args.includes('model_reasoning_effort="low"'), args.at(-1)], [true, true, "-"]);
    // The instructions keep their quotes and line breaks.
    equal(args.some((a) => a.startsWith('developer_instructions="Say \\"hi\\".\\nTwo lines.')), true);
  });
});

describe("askCodex", () => {
  const dir = mkdtempSync(join(tmpdir(), "codex-test-"));
  after(() => rmSync(dir, { recursive: true, force: true }));
  const program = (name: string, body: string) => {
    const file = join(dir, `${name}.mjs`);
    writeFileSync(file, body);
    return { command: { file: process.execPath, args: [file] } };
  };
  const print = (events: unknown[]): string => events.map((e) => `console.log(${JSON.stringify(JSON.stringify(e))});`).join("\n");
  const schemaFolders = (): number => readdirSync(tmpdir()).filter((f) => f.startsWith("ai-stock-advisor-schema-")).length;

  it("sends the prompt on standard input without API keys, and clears its schema file away", async () => {
    const echo = `import { readFileSync } from "node:fs"; let t="";for await (const c of process.stdin) t+=c;
      const schema = JSON.parse(readFileSync(process.argv[process.argv.indexOf("--output-schema") + 1], "utf8"));
      ${print([SEARCHED])}
      console.log(JSON.stringify({type:"item.completed",item:{type:"agent_message",text:JSON.stringify({prompt:t,key:process.env.OPENAI_API_KEY??null,schema})}}));${print([DONE])}`;
    process.env.OPENAI_API_KEY = "sk-should-not-be-seen";
    const before = schemaFolders();
    try {
      const answer = await askCodex(request, program("echo", echo));
      equal(answer.output, { prompt: "What happened?", key: null, schema: { type: "object" } });
      equal([answer.model, answer.queries, answer.pages.length, answer.listPriceUsd], ["gpt-6.3-astra", ["Sandisk results"], 2, null]);
      equal(schemaFolders() <= before, true);
    } finally {
      delete process.env.OPENAI_API_KEY;
    }
  });

  it("reports a missing or misshapen answer, an early exit, endless searching and a run that hangs", async () => {
    const hang = "setInterval(() => {}, 1000);";
    await Promise.all([
      rejects(askCodex(request, program("empty", print([DONE]))), /without an answer/),
      rejects(askCodex(request, program("words", print([PLAN, DONE]))), /asked form/),
      rejects(askCodex(request, program("crash", 'console.error("Error: Unknown feature flag: x"); process.exit(1);')), /Update Codex/),
      rejects(askCodex(request, program("search", print(Array.from({ length: 11 }, () => SEARCHED)) + hang)), /searched for too long/),
      rejects(askCodex(request, program("shell", print([{ type: "item.started", item: { type: "command_execution" } }]) + hang)), /other than web search/),
      rejects(askCodex(request, { ...program("hang", hang), timeoutMs: 400 }), /too long/),
    ]);
  });
});
