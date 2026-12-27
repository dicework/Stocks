import { rejects } from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { after, describe, it } from "node:test";

import { equal, isNull, throwsMatching } from "../core/testing.ts";
import {
  askClaude,
  claudeArguments,
  type ClaudeRequest,
  describeSignIn,
  explainError,
  findClaude,
  newRun,
  planUsage,
  readEvent,
  subscriptionEnv,
} from "./claude-code.ts";

const request: ClaudeRequest = { system: "sys", prompt: "What happened?", schema: { type: "object" }, effort: "low", maxWebSearches: 2 };

// The events a real run sends, shortened (Claude Code 2.1.353).
const INIT = { type: "system", subtype: "init", tools: ["StructuredOutput", "WebSearch"], model: "claude-opus-5-6", apiKeySource: "none" };
const SEARCH = { type: "assistant", message: { content: [{ type: "tool_use", name: "WebSearch", input: { query: "Sandisk results", mode: "standard" } }] } };
const RESULTS = {
  type: "user",
  message: { content: [{ type: "tool_result", content: "Links: …" }] },
  tool_use_result: {
    query: "Sandisk results",
    results: [{ tool_use_id: "x", content: [{ title: "a", url: "https://a.example/1" }, { title: "b", url: "https://b.example/2" }] }, "A summary naming https://made-up.example"],
  },
};
const LIMITS = {
  type: "rate_limit_event",
  rate_limit_info: { status: "allowed", resetsAt: 1_798_047_600, unifiedWindows: { five_hour: { utilization: 0.021 }, seven_day: { utilization: 0.4 } } },
};
const ANSWER = { type: "assistant", message: { content: [{ type: "tool_use", name: "StructuredOutput", input: { summary: "Good quarter" } }] } };
const DONE = { type: "result", subtype: "success", is_error: false, total_cost_usd: 0.05 };

function replay(...events: unknown[]) {
  const run = newRun();
  for (const e of events) readEvent(run, e, 1000);
  return run;
}

describe("readEvent", () => {
  it("collects the searches, the pages they returned, the answer and the plan's usage", () => {
    const run = replay(INIT, SEARCH, LIMITS, RESULTS, ANSWER, DONE);
    equal(run.queries, ["Sandisk results"]);
    // A page only named in the search tool's own text was not returned by the search.
    equal(run.pages, ["https://a.example/1", "https://b.example/2"]);
    equal(run.output, { summary: "Good quarter" });
    equal(run.usage, { fiveHourPct: 2.1, sevenDayPct: 40, resetsAt: 1_798_047_600_000, readAt: 1000 });
    equal([run.model, run.listPriceUsd, run.finished, run.error], ["claude-opus-5-6", 0.05, true, null]);
  });

  it("refuses a run that would use an API key", () => {
    equal(/instead of your Claude plan/.test(replay({ ...INIT, apiKeySource: "ANTHROPIC_API_KEY" }).error ?? ""), true);
    isNull(replay({ ...INIT, apiKeySource: "none" }).error);
  });

  it("treats is_error as a failure even when the subtype says success", () => {
    const run = replay(INIT, { ...DONE, is_error: true, result: "Not logged in · Please run /login" });
    equal(/not signed in to a Claude plan/.test(run.error ?? ""), true);
    equal(/too long/.test(replay(INIT, { type: "result", subtype: "error_max_turns", is_error: true }).error ?? ""), true);
  });

  it("ignores events it does not know", () => {
    equal(replay(null, "text", 3, { type: "new_kind" }, { type: "user", message: {} }), newRun());
  });
});

describe("subscriptionEnv", () => {
  it("drops every key and provider that would win over the subscription", () => {
    const env = subscriptionEnv({
      PATH: "/bin", ANTHROPIC_API_KEY: "k", ANTHROPIC_AUTH_TOKEN: "t", anthropic_base_url: "u", CLAUDE_CODE_USE_BEDROCK: "1", CLAUDE_CODE_SIMPLE: "1", CLAUDECODE: "1",
      CLAUDE_CONFIG_DIR: "/cfg", CLAUDE_CODE_OAUTH_TOKEN: "plan", CLAUDE_CODE_GIT_BASH_PATH: "bash", TYPESAFE_API_KEY: "jev",
    });
    equal(Object.keys(env).sort(), ["CLAUDE_CODE_GIT_BASH_PATH", "CLAUDE_CODE_OAUTH_TOKEN", "CLAUDE_CONFIG_DIR", "PATH", "TYPESAFE_API_KEY"]);
  });
});

describe("claudeArguments", () => {
  it("allows web search and nothing else, and loads no settings", () => {
    const args = claudeArguments(request);
    const after_ = (flag: string): string | undefined => args[args.indexOf(flag) + 1];
    equal([after_("--tools"), after_("--allowedTools"), after_("--setting-sources"), after_("--permission-mode")], ["WebSearch", "WebSearch", "", "dontAsk"]);
    // --bare ignores the subscription and wants an API key.
    equal(args.includes("--bare"), false);
    // The prompt goes in on standard input, never on the command line.
    equal(args.includes(request.prompt), false);
  });
});

describe("findClaude", () => {
  const name = process.platform === "win32" ? "claude.exe" : "claude";
  it("looks on the PATH first, then in the usual places, and says so when there is none", () => {
    const local = join("/home/me", ".local", "bin", name);
    equal(findClaude({ PATH: ["/x", "/y"].join(delimiter) }, "/home/me", (p) => p === join("/y", name) || p === local), join("/y", name));
    equal(findClaude({ PATH: "/x" }, "/home/me", (p) => p === local), local);
    isNull(findClaude({ PATH: "/x" }, "/home/me", () => false));
    isNull(findClaude({ PATH: "/x", CLAUDE_CODE_PATH: "/gone" }, "/home/me", (p) => p === local));
  });
});

describe("describeSignIn", () => {
  it("accepts a Claude plan and never repeats the account", () => {
    equal(describeSignIn(JSON.stringify({ loggedIn: true, authMethod: "claude.ai", email: "me@example.com", subscriptionType: "max" })), "Signed in with your Claude plan (max)");
  });
  it("refuses an API account and a missing sign-in", () => {
    throwsMatching(() => describeSignIn(JSON.stringify({ loggedIn: true, authMethod: "api_key" })), /API account/);
    throwsMatching(() => describeSignIn(JSON.stringify({ loggedIn: false, authMethod: "none" })), /not signed in/);
  });
});

describe("explainError", () => {
  it("names a used-up plan and an outdated program", () => {
    equal(/limit is used up/.test(explainError("You've hit your session limit · resets 3pm")), true);
    equal(/claude update/.test(explainError("error: unknown option '--safe-mode'")), true);
  });
});

describe("askClaude", () => {
  const dir = mkdtempSync(join(tmpdir(), "claude-code-test-"));
  after(() => rmSync(dir, { recursive: true, force: true }));
  /** A stand-in program: prints the events, then what it was given on standard input. */
  const program = (name: string, body: string) => {
    const file = join(dir, `${name}.mjs`);
    writeFileSync(file, body);
    return { command: { file: process.execPath, args: [file] } };
  };
  const print = (events: unknown[]): string => events.map((e) => `console.log(${JSON.stringify(JSON.stringify(e))});`).join("\n");

  it("sends the prompt on standard input and returns the checked parts of the stream", async () => {
    const searched: string[] = [];
    const echo = `let t="";for await (const c of process.stdin) t+=c;${print([INIT, SEARCH, LIMITS, RESULTS])}
      console.log(JSON.stringify({type:"assistant",message:{content:[{type:"tool_use",name:"StructuredOutput",input:{prompt:t,key:process.env.ANTHROPIC_API_KEY??null}}]}}));${print([DONE])}`;
    process.env.ANTHROPIC_API_KEY = "sk-should-not-be-seen";
    try {
      const answer = await askClaude({ ...request, onSearch: (q) => searched.push(q) }, program("echo", echo));
      equal(answer.output, { prompt: "What happened?", key: null });
      equal(answer.pages, ["https://a.example/1", "https://b.example/2"]);
      equal(searched, ["Sandisk results"]);
      equal(planUsage()?.fiveHourPct, 2.1);
    } finally {
      delete process.env.ANTHROPIC_API_KEY;
    }
  });

  it("stops at once when an API key would be used", async () => {
    const hang = `${print([{ ...INIT, apiKeySource: "ANTHROPIC_API_KEY" }])} setInterval(() => {}, 1000);`;
    await rejects(askClaude(request, program("key", hang)), /instead of your Claude plan/);
  });

  it("reports a missing answer, an early exit and a run that hangs", async () => {
    await Promise.all([
      rejects(askClaude(request, program("empty", print([INIT, DONE]))), /without an answer/),
      rejects(askClaude(request, program("crash", `console.error("error: unknown option '--safe-mode'"); process.exit(1);`)), /claude update/),
      rejects(askClaude(request, { ...program("hang", "setInterval(() => {}, 1000);"), timeoutMs: 400 }), /too long/),
    ]);
  });
});
