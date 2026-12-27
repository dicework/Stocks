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

import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { delimiter, join } from "node:path";

export const CLAUDE_MODEL = "claude-opus-5-6";

export type ClaudeEffort = "low" | "medium" | "high" | "xhigh" | "max";

export interface ClaudeRequest {
  system: string;
  prompt: string;
  /** JSON Schema the answer must match. */
  schema: Record<string, unknown>;
  effort: ClaudeEffort;
  /** Told to Claude in the prompt by the caller; here it only sets the turn limit that stops a runaway run. */
  maxWebSearches: number;
  onSearch?: (query: string) => void;
}

/** How much of the plan's limits is used, in percent, as Claude Code last reported it. */
export interface PlanUsage {
  fiveHourPct: number | null;
  sevenDayPct: number | null;
  /** When the current limit window starts over, epoch milliseconds. */
  resetsAt: number | null;
  readAt: number;
}

export interface ClaudeAnswer {
  /** The structured answer; the caller still validates it. */
  output: unknown;
  model: string;
  /** What it searched for, in order. */
  queries: string[];
  /** Every page address its searches returned. */
  pages: string[];
  /** What the tokens would cost at API list prices. Nothing is charged for a run on a plan. */
  listPriceUsd: number;
}

/** Asks Claude one question. Replaced by a stand-in in tests. */
export type AskClaude = (request: ClaudeRequest) => Promise<ClaudeAnswer>;

// --------------------------------------------------------------------------
// Finding the program
// --------------------------------------------------------------------------

export const NOT_INSTALLED =
  "Claude Code was not found on this computer. Install it from claude.com/claude-code, run claude once in a terminal and sign in with your Claude plan.";
const NOT_SIGNED_IN =
  "Claude Code is not signed in to a Claude plan. Open a terminal, run claude, type /login and sign in with your Claude account.";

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
  listPriceUsd: number;
  usage: PlanUsage | null;
  finished: boolean;
  error: string | null;
}

export function newRun(): RunState {
  return { model: null, output: undefined, queries: [], pages: [], listPriceUsd: 0, usage: null, finished: false, error: null };
}

const percent = (window: unknown): number | null =>
  isObject(window) && typeof window.utilization === "number" ? Math.round(window.utilization * 1000) / 10 : null;

/** Turns the program's own error text into one a person can act on. */
export function explainError(text: string): string {
  if (/not logged in|login expired|run \/login|authentication|oauth token/i.test(text)) return NOT_SIGNED_IN;
  if (/unknown option/i.test(text)) return "This version of Claude Code is too old for the app. Run claude update in a terminal, then try again.";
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
      run.error = `Stopped: Claude Code wanted to use an API key (${source}) instead of your Claude plan. Sign in to the plan with /login in Claude Code.`;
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

const RUN_TIMEOUT_MS = 10 * 60_000;

/** The command line: one question, one structured answer, web search and nothing else. */
export function claudeArguments(request: ClaudeRequest): string[] {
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
    "--model", CLAUDE_MODEL,
    "--effort", request.effort,
    // Each search is a turn; the rest leaves room for thinking and the answer.
    "--max-turns", String(request.maxWebSearches * 2 + 6),
    "--system-prompt", request.system,
    "--json-schema", JSON.stringify(request.schema),
  ];
}

export interface RunOptions {
  /** The program, and arguments placed before the app's own; tests run a stand-in this way. */
  command?: { file: string; args: string[] };
  timeoutMs?: number;
}

/** Asks Claude one question on the owner's plan. Rejects with a message fit for the dashboard. */
export function askClaude(request: ClaudeRequest, options: RunOptions = {}): Promise<ClaudeAnswer> {
  const file = options.command?.file ?? findClaude();
  if (file === null) return Promise.reject(new Error(NOT_INSTALLED));

  return new Promise((resolve, reject) => {
    const run = newRun();
    const child: ChildProcess = spawn(file, [...(options.command?.args ?? []), ...claudeArguments(request)], {
      cwd: workFolder(),
      env: subscriptionEnv(process.env),
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });

    let settled = false;
    const settle = (error: Error | null): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (run.usage !== null) lastUsage = run.usage;
      if (error !== null) {
        child.kill();
        reject(error);
        return;
      }
      resolve({ output: run.output, model: run.model ?? CLAUDE_MODEL, queries: run.queries, pages: run.pages, listPriceUsd: run.listPriceUsd });
    };
    const timer = setTimeout(() => settle(new Error("Claude took too long to answer; try again")), options.timeoutMs ?? RUN_TIMEOUT_MS);

    let rest = "";
    let errors = "";
    const readLine = (line: string): void => {
      if (line.trim() === "") return;
      let event: unknown;
      try {
        event = JSON.parse(line);
      } catch {
        return; // Not an event; the program may print notices.
      }
      const searches = run.queries.length;
      readEvent(run, event, Date.now());
      for (const query of run.queries.slice(searches)) request.onSearch?.(query);
      // An API key in use must stop before it is billed, not once the run is over.
      if (run.error !== null && !run.finished) settle(new Error(run.error));
    };

    child.stdout?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      const lines = (rest + chunk).split("\n");
      rest = lines.pop() ?? "";
      for (const line of lines) readLine(line);
    });
    child.stderr?.setEncoding("utf8");
    child.stderr?.on("data", (chunk: string) => {
      errors = (errors + chunk).slice(-4000);
    });
    child.on("error", (error) => settle(new Error(`Claude Code could not be started: ${error.message}`)));
    child.on("close", () => {
      readLine(rest);
      if (run.error !== null) settle(new Error(run.error));
      else if (!run.finished) settle(new Error(explainError(errors)));
      else if (run.output === undefined) settle(new Error("Claude finished without an answer; try again"));
      else settle(null);
    });

    // The program may exit before reading everything; its own error is the one to report.
    child.stdin?.on("error", () => undefined);
    child.stdin?.end(request.prompt);
  });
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
  if (!isObject(status) || status.loggedIn !== true) throw new Error(NOT_SIGNED_IN);
  if (status.authMethod !== "claude.ai" && status.authMethod !== "oauth_token") {
    throw new Error("Claude Code is signed in with an API account, not a Claude plan. Run claude in a terminal, type /login and choose your Claude account.");
  }
  const plan = typeof status.subscriptionType === "string" ? status.subscriptionType : null;
  return plan === null ? "Signed in with your Claude account" : `Signed in with your Claude plan (${plan})`;
}

/** Checks the sign-in without asking Claude anything, so it uses none of the plan. */
export function checkSignIn(): Promise<string> {
  const file = findClaude();
  if (file === null) return Promise.reject(new Error(NOT_INSTALLED));
  return new Promise((resolve, reject) => {
    const child = spawn(file, ["auth", "status"], { cwd: workFolder(), env: subscriptionEnv(process.env), windowsHide: true, timeout: 30_000 });
    let output = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      output += chunk;
    });
    child.on("error", (error) => reject(new Error(`Claude Code could not be started: ${error.message}`)));
    child.on("close", () => {
      try {
        resolve(describeSignIn(output));
      } catch (error) {
        reject(error);
      }
    });
  });
}
