/**
 * Claude through the Claude Code program on this computer, signed in with the
 * owner's own Claude subscription. No API key is used or needed.
 *
 * Each question starts the `claude` program once, gives it the prompt on standard
 * input and reads its answer as a stream of JSON events. The program is locked down:
 * web search is the only tool it gets, nothing on this computer can be read or run,
 * and no settings, plugins or memory files are loaded.
 *
 * Two guards keep it on the subscription. Every variable that could point Claude Code
 * at an API account is removed from its environment, and a run that reports an API key
 * anyway is stopped. This is for the owner's own use of their own plan: the app never
 * reads, stores or passes on the sign-in.
 */

import { existsSync, mkdirSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { delimiter, join } from "node:path";

import { type AiAnswer, type AiRequest, RUN_TIMEOUT_MS, runJsonLines, type RunOptions } from "./ai.ts";

/** How much of the plan's limits is used, in percent, as Claude Code last reported it. */
export interface PlanUsage {
  fiveHourPct: number | null;
  sevenDayPct: number | null;
  /** When the current limit window starts over, epoch milliseconds. */
  resetsAt: number | null;
  readAt: number;
}

// --------------------------------------------------------------------------
// Finding the program
// --------------------------------------------------------------------------

export const NOT_INSTALLED =
  "Claude Code was not found on this computer. Install it from claude.com/claude-code, then log in here.";
const NOT_SIGNED_IN =
  "Claude is not signed in to a Claude plan. Log in with the Claude button at the top of the page.";

/** Where the `claude` program is, or null. CLAUDE_CODE_PATH overrides the search. */
export function findClaude(env: NodeJS.ProcessEnv = process.env, home: string = homedir(), exists: (path: string) => boolean = existsSync): string | null {
  const own = env.CLAUDE_CODE_PATH?.trim();
  if (own) return exists(own) ? own : null;
  // Only the real program: a .cmd wrapper needs a shell, and prompts must never pass through one.
  const name = process.platform === "win32" ? "claude.exe" : "claude";
  const folders = [
    ...(env.PATH ?? env.Path ?? "").split(delimiter),
    join(home, ".local", "bin"),
    join(home, ".claude", "local"),
    "/opt/homebrew/bin",
    "/usr/local/bin",
  ];
  for (const folder of folders) {
    if (folder === "") continue;
    const path = join(folder, name);
    if (exists(path)) return path;
  }
  return null;
}

/** The Claude variables the program may see: where its settings and shell are, and a plan's own long-lived sign-in. */
const KEPT_VARIABLES = new Set(["CLAUDE_CONFIG_DIR", "CLAUDE_CODE_GIT_BASH_PATH", "CLAUDE_CODE_OAUTH_TOKEN"]);

/**
 * The environment for the program. An API key or another provider in it would win over
 * the subscription, so every ANTHROPIC_ and CLAUDE variable but the kept ones is left out.
 */
export function subscriptionEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return Object.fromEntries(
    Object.entries(env).filter(([name]) => {
      const upper = name.toUpperCase();
      return KEPT_VARIABLES.has(upper) || !(upper.startsWith("ANTHROPIC_") || upper.startsWith("CLAUDE"));
    }),
  );
}

/** An empty folder to run in, so no project file is in reach. */
function workFolder(): string {
  const dir = join(tmpdir(), "ai-stock-advisor-claude");
  mkdirSync(dir, { recursive: true });
  return dir;
}

// --------------------------------------------------------------------------
// Reading its events
// --------------------------------------------------------------------------

type Json = Record<string, unknown>;

const isObject = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

/** What a run has produced so far. */
export interface RunState {
  model: string | null;
  output: unknown;
  queries: string[];
  pages: string[];
  listPriceUsd: number | null;
  usage: PlanUsage | null;
  finished: boolean;
  error: string | null;
}

export function newRun(): RunState {
  return { model: null, output: undefined, queries: [], pages: [], listPriceUsd: null, usage: null, finished: false, error: null };
}

const percent = (window: unknown): number | null =>
  isObject(window) && typeof window.utilization === "number" ? Math.round(window.utilization * 1000) / 10 : null;

/** Turns the program's own error text into one a person can act on. */
export function explainError(text: string): string {
  if (/not logged in|login expired|run \/login|authentication|oauth token/i.test(text)) return NOT_SIGNED_IN;
  if (/unknown option/i.test(text)) return "This version of Claude Code is too old for the app. Run claude update in a terminal, then try again.";
  if (/selected model|model .*(not exist|not available|not have access)/i.test(text)) {
    return "Your Claude plan or your version of Claude Code does not offer the chosen model. Press Claude at the top of the page and choose another one under Advanced.";
  }
  if (/(session|usage|weekly|5-hour|opus) limit|limit reached|rate.?limit/i.test(text)) {
    return `Your Claude plan's limit is used up for now (${text.trim().slice(0, 200)}). Try again after it resets.`;
  }
  return `Claude Code stopped with an error: ${text.trim().slice(0, 300) || "no reason given"}`;
}

/** Updates `run` with one event of the program's stream-json output. Unknown events are ignored. */
export function readEvent(run: RunState, event: unknown, now: number): void {
  if (!isObject(event)) return;

  if (event.type === "system" && event.subtype === "init") {
    if (typeof event.model === "string") run.model = event.model;
    const source = typeof event.apiKeySource === "string" ? event.apiKeySource : "none";
    if (source !== "none" && !/oauth/i.test(source)) {
      run.error = `Stopped: Claude Code wanted to use an API key (${source}) instead of your Claude plan. Log in with the Claude button at the top of the page.`;
    }
    return;
  }

  if (event.type === "assistant" && isObject(event.message)) {
    for (const block of list(event.message.content)) {
      if (!isObject(block) || block.type !== "tool_use" || !isObject(block.input)) continue;
      if (block.name === "WebSearch" && typeof block.input.query === "string") run.queries.push(block.input.query);
      if (block.name === "StructuredOutput") run.output = block.input;
    }
    return;
  }

  if (event.type === "user" && isObject(event.tool_use_result)) {
    // Text entries here are the search tool's own summary; only listed pages count as seen.
    for (const result of list(event.tool_use_result.results)) {
      if (!isObject(result)) continue;
      for (const page of list(result.content)) if (isObject(page) && typeof page.url === "string") run.pages.push(page.url);
    }
    return;
  }

  if (event.type === "rate_limit_event" && isObject(event.rate_limit_info)) {
    const info = event.rate_limit_info;
    const windows = isObject(info.unifiedWindows) ? info.unifiedWindows : {};
    run.usage = {
      fiveHourPct: percent(windows.five_hour),
      sevenDayPct: percent(windows.seven_day),
      resetsAt: typeof info.resetsAt === "number" ? info.resetsAt * 1000 : null,
      readAt: now,
    };
    return;
  }

  if (event.type === "result") {
    run.finished = true;
    if (typeof event.total_cost_usd === "number") run.listPriceUsd = event.total_cost_usd;
    if (event.structured_output !== undefined && event.structured_output !== null) run.output = event.structured_output;
    // A failed sign-in or a used-up limit still says "success"; is_error is what tells.
    if (event.is_error === true || event.subtype !== "success") {
      const detail = typeof event.result === "string" && event.result !== "" ? event.result : String(event.subtype);
      run.error ??= event.subtype === "error_max_turns" ? "Claude searched for too long without an answer; try again" : explainError(detail);
    }
  }
}

// --------------------------------------------------------------------------
// Running it
// --------------------------------------------------------------------------

let lastUsage: PlanUsage | null = null;

/** The plan usage the last run reported; null until Claude has been asked something. */
export function planUsage(): PlanUsage | null {
  return lastUsage;
}

/** The command line: one question, one structured answer, web search and nothing else. */
export function claudeArguments(request: AiRequest): string[] {
  return [
    "-p",
    "--output-format", "stream-json", "--verbose",
    "--tools", "WebSearch",
    "--allowedTools", "WebSearch",
    "--permission-mode", "dontAsk",
    "--permission-prompts", "none",
    "--strict-mcp-config",
    "--setting-sources", "",
    "--safe-mode",
    "--disable-slash-commands",
    "--no-session-persistence",
    "--model", request.model,
    "--effort", request.effort,
    // Each search is a turn; the rest leaves room for thinking and the answer.
    "--max-turns", String(request.maxWebSearches * 2 + 6),
    "--system-prompt", `${request.system}\n\nUse the "standard" mode of your web search tool.`,
    "--json-schema", JSON.stringify(request.schema),
  ];
}

/** Asks Claude one question on the owner's plan. Rejects with a message fit for the dashboard. */
export async function askClaude(request: AiRequest, options: RunOptions = {}): Promise<AiAnswer> {
  const file = options.command?.file ?? findClaude();
  if (file === null) throw new Error(NOT_INSTALLED);

  const run = newRun();
  try {
    const errors = await runJsonLines(
      {
        file,
        args: [...(options.command?.args ?? []), ...claudeArguments(request)],
        cwd: workFolder(),
        env: subscriptionEnv(process.env),
        input: request.prompt,
        timeoutMs: options.timeoutMs ?? RUN_TIMEOUT_MS,
        title: "Claude",
      },
      (event) => {
        readEvent(run, event, Date.now());
        // An API key in use must stop before it is billed, not once the run is over.
        return run.error !== null && !run.finished ? new Error(run.error) : null;
      },
    );
    if (run.error !== null) throw new Error(run.error);
    if (!run.finished) throw new Error(explainError(errors));
    if (run.output === undefined) throw new Error("Claude finished without an answer; try again");
    return { output: run.output, model: run.model ?? request.model, queries: run.queries, pages: run.pages, listPriceUsd: run.listPriceUsd };
  } finally {
    if (run.usage !== null) lastUsage = run.usage;
  }
}

// --------------------------------------------------------------------------
// Sign-in
// --------------------------------------------------------------------------

/** What `claude auth status` says, in words. Throws when it is not a Claude plan. Never repeats the account's details. */
export function describeSignIn(output: string): string {
  let status: unknown;
  try {
    status = JSON.parse(output);
  } catch {
    throw new Error(explainError(output));
  }
  if (!isObject(status) || status.loggedIn !== true) throw new Error("Claude is not signed in.");
  if (status.authMethod !== "claude.ai" && status.authMethod !== "oauth_token") {
    throw new Error("Claude Code is signed in with an API account, not a Claude plan. Log in with your Claude account.");
  }
  const plan = typeof status.subscriptionType === "string" ? status.subscriptionType : null;
  return plan === null ? "Signed in with your Claude account" : `Signed in with your Claude plan (${plan})`;
}
