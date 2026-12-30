/**
 * Codex through OpenAI's own program on this computer, signed in with the owner's own
 * ChatGPT plan. It is asked the same questions as Claude (claude-code.ts) and held to
 * the same rules. No API key is used or needed.
 *
 * Codex is made for writing code, so everything that reaches this computer is switched
 * off: no commands, no files, no browser, no plugins or connected apps, and none of the
 * owner's own Codex settings. Web search is what remains. Switching off something this
 * version does not know makes the program refuse to start, which is what we want: a
 * renamed tool must not slip through. A run that uses such a tool anyway is stopped.
 */

import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { delimiter, join } from "node:path";

import { type AiAnswer, type AiRequest, RUN_TIMEOUT_MS, runJsonLines, type RunOptions } from "./ai.ts";

export const CODEX_NOT_INSTALLED = "Codex was not found on this computer. Install it from OpenAI first, then log in here.";
const NOT_SIGNED_IN = "Codex is not signed in to a ChatGPT plan. Log in with the Codex button at the top of the page.";

/** Where the `codex` program is, or null. CODEX_PATH overrides the search. */
export function findCodex(env: NodeJS.ProcessEnv = process.env, home: string = homedir(), exists: (path: string) => boolean = existsSync): string | null {
  const own = env.CODEX_PATH?.trim();
  if (own) return exists(own) ? own : null;
  // Only the real program: a .cmd wrapper needs a shell.
  const name = process.platform === "win32" ? "codex.exe" : "codex";
  const folders = [
    ...(env.PATH ?? env.Path ?? "").split(delimiter),
    ...(env.LOCALAPPDATA ? [join(env.LOCALAPPDATA, "Programs", "OpenAI", "Codex", "bin")] : []),
    join(home, ".local", "bin"),
    "/opt/homebrew/bin",
    "/usr/local/bin",
  ];
  return folders.filter((folder) => folder !== "").map((folder) => join(folder, name)).find(exists) ?? null;
}

/** The environment without API keys, which would win over the plan. CODEX_HOME stays: it says where the login is kept. */
export function codexEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return Object.fromEntries(
    Object.entries(env).filter(([name]) => {
      const upper = name.toUpperCase();
      return upper === "CODEX_HOME" || !(upper.startsWith("OPENAI_") || upper.startsWith("CODEX_"));
    }),
  );
}

/** What `codex login status` says, in words. It prints to standard error, after any warnings. */
export function describeCodexSignIn(stdout: string, stderr: string): string {
  const text = `${stdout}\n${stderr}`;
  if (/^not logged in/im.test(text)) throw new Error("Codex is not signed in.");
  if (/^logged in using chatgpt/im.test(text)) return "Signed in with your ChatGPT plan";
  // The program names part of the key here, so its own words are not passed on.
  if (/^(logged in using|api key configured)/im.test(text)) throw new Error("Codex is signed in with an API key, not a ChatGPT plan. Log in with your ChatGPT account.");
  throw new Error("Codex gave an answer this app does not know. Update Codex, then check again.");
}

// --------------------------------------------------------------------------
// Reading its events
// --------------------------------------------------------------------------

type Json = Record<string, unknown>;

const isObject = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

/** Steps that would mean Codex did something on this computer. */
const FORBIDDEN_STEPS = new Set(["command_execution", "file_change", "computer_use", "browser_use", "collab_tool_call"]);

export interface CodexRun {
  /** The last thing it said, which is the answer once the run is finished. */
  lastMessage: string | null;
  queries: string[];
  pages: string[];
  finished: boolean;
  error: string | null;
}

export const newCodexRun = (): CodexRun => ({ lastMessage: null, queries: [], pages: [], finished: false, error: null });

/** Turns the program's own error text into one a person can act on. */
export function explainCodexError(text: string): string {
  if (/401|unauthorized|not logged in|log ?in again|refresh token/i.test(text)) return NOT_SIGNED_IN;
  if (/unknown feature flag|unexpected argument|unrecognized|invalid value/i.test(text)) return "This version of Codex does not fit the app. Update Codex, then try again.";
  if (/model.*(not supported|not found|does not exist|not available|requires a newer)/i.test(text)) {
    return "Your ChatGPT plan or your version of Codex does not offer the chosen model. Press Codex at the top of the page and choose another one under Advanced.";
  }
  if (/usage limit|limit reached|rate.?limit|quota|out of credits/i.test(text)) {
    return `Your ChatGPT plan's limit is used up for now (${text.trim().slice(0, 200)}). Try again after it resets.`;
  }
  return `Codex stopped with an error: ${text.trim().slice(0, 300) || "no reason given"}`;
}

/** Updates `run` with one event of `codex exec --json`. Unknown events are ignored. */
export function readCodexEvent(run: CodexRun, event: unknown): void {
  if (!isObject(event)) return;

  if ((event.type === "item.started" || event.type === "item.completed") && isObject(event.item)) {
    const { item } = event;
    // Its own list of connected services is built in and always empty here; any other one is not ours.
    if (FORBIDDEN_STEPS.has(String(item.type)) || (item.type === "mcp_tool_call" && item.server !== "codex")) {
      run.error = "Stopped: Codex tried to use something other than web search. Update Codex, then try again.";
      return;
    }
    if (event.type !== "item.completed") return;
    if (item.type === "agent_message" && typeof item.text === "string") run.lastMessage = item.text;
    if (item.type === "web_search") {
      if (isObject(item.action) && item.action.type === "search" && typeof item.query === "string" && item.query !== "") run.queries.push(item.query);
      for (const page of list(item.results)) if (isObject(page) && typeof page.url === "string") run.pages.push(page.url);
    }
    return;
  }

  // It reports every lost connection as an error and tries again, so only a refused login ends the run here.
  if (event.type === "error" && typeof event.message === "string" && /\b401\b/.test(event.message)) run.error = NOT_SIGNED_IN;
  if (event.type === "turn.failed") {
    run.error ??= explainCodexError(isObject(event.error) && typeof event.error.message === "string" ? event.error.message : "");
  }
  if (event.type === "turn.completed") run.finished = true;
}

// --------------------------------------------------------------------------
// Running it
// --------------------------------------------------------------------------

const SWITCHED_OFF = [
  "shell_tool", "unified_exec", "apps", "plugins", "remote_plugin", "hooks", "multi_agent",
  "browser_use", "browser_use_external", "browser_use_full_cdp_access", "in_app_browser", "computer_use",
  "view_image", "image_generation",
] as const;

/** The command line: one question, one structured answer, web search and nothing else. */
export function codexArguments(request: AiRequest, schemaFile: string): string[] {
  // Values after -c are TOML, which reads a JSON string as it is.
  const setting = (name: string, value: string): string[] => ["-c", `${name}=${JSON.stringify(value)}`];
  return [
    "exec",
    "--json",
    "--ephemeral",
    "--ignore-user-config",
    "--ignore-rules",
    "--skip-git-repo-check",
    "--sandbox", "read-only",
    ...SWITCHED_OFF.flatMap((name) => ["--disable", name]),
    "--model", request.model,
    ...setting("model_reasoning_effort", request.effort),
    ...setting("web_search", "live"),
    ...setting("approval_policy", "never"),
    ...setting("developer_instructions", `${request.system}\n\nWeb search is the only tool you need. Your last message must be the answer in the asked JSON form and nothing else.`),
    "--output-schema", schemaFile,
    // The prompt comes on standard input.
    "-",
  ];
}

/** An empty folder to run in, so no project file is in reach. */
function workFolder(): string {
  const dir = join(tmpdir(), "ai-stock-advisor-codex");
  mkdirSync(dir, { recursive: true });
  return dir;
}

function parseAnswer(text: string | null): unknown {
  if (text === null) throw new Error("Codex finished without an answer; try again");
  try {
    return JSON.parse(text);
  } catch {
    throw new Error("Codex did not answer in the asked form; try again");
  }
}

/** Asks Codex one question on the owner's plan. Rejects with a message fit for the dashboard. */
export async function askCodex(request: AiRequest, options: RunOptions = {}): Promise<AiAnswer> {
  const file = options.command?.file ?? findCodex();
  if (file === null) throw new Error(CODEX_NOT_INSTALLED);

  const run = newCodexRun();
  // Room to look again after a poor result, like Claude's turn limit gives.
  const mostSearches = request.maxWebSearches * 2 + 6;
  const schemaFolder = mkdtempSync(join(tmpdir(), "ai-stock-advisor-schema-"));
  try {
    const schemaFile = join(schemaFolder, "answer.json");
    writeFileSync(schemaFile, JSON.stringify(request.schema), "utf8");
    const errors = await runJsonLines(
      {
        file,
        args: [...(options.command?.args ?? []), ...codexArguments(request, schemaFile)],
        cwd: workFolder(),
        env: codexEnv(process.env),
        input: request.prompt,
        timeoutMs: options.timeoutMs ?? RUN_TIMEOUT_MS,
        title: "Codex",
      },
      (event) => {
        readCodexEvent(run, event);
        if (run.queries.length > mostSearches) return new Error("Codex searched for too long without an answer; try again");
        return run.error === null ? null : new Error(run.error);
      },
    );
    if (!run.finished) throw new Error(explainCodexError(errors));
    return { output: parseAnswer(run.lastMessage), model: request.model, queries: run.queries, pages: run.pages, listPriceUsd: null };
  } finally {
    rmSync(schemaFolder, { recursive: true, force: true });
  }
}
