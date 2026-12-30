/**
 * What Claude and Codex have in common: their names, how one is asked a question, and
 * running a company's program that answers in lines of JSON.
 *
 * Both get the same question and give the same kind of answer, so nothing outside
 * src/data needs to know which of the two it is talking to.
 */

import { type ChildProcess, spawn } from "node:child_process";

export const AI_NAMES = ["claude", "codex"] as const;
export type AiName = (typeof AI_NAMES)[number];

export const isAiName = (value: unknown): value is AiName => AI_NAMES.some((name) => name === value);

/** What people call them. */
export const AI_TITLES: Readonly<Record<AiName, string>> = { claude: "Claude", codex: "Codex" };

/** Who gave a saved answer. Answers saved before Codex was added carry no name: they are Claude's. */
export const aiOf = (saved: { ai?: AiName }): AiName => saved.ai ?? "claude";

/** "Claude", or "Claude and Codex". */
export const aiList = (names: readonly AiName[]): string => names.map((n) => AI_TITLES[n]).join(" and ");

export const AI_EFFORTS = ["low", "medium", "high"] as const;
export type AiEffort = (typeof AI_EFFORTS)[number];

export interface AiRequest {
  system: string;
  prompt: string;
  /** JSON Schema the answer must match. */
  schema: Record<string, unknown>;
  model: string;
  effort: AiEffort;
  /** Told to the AI in the prompt by the caller; the runners only use it to stop a runaway run. */
  maxWebSearches: number;
}

export interface AiAnswer {
  /** The structured answer; the caller still validates it. */
  output: unknown;
  model: string;
  /** What it searched for, in order. */
  queries: string[];
  /** Every page address its searches returned. */
  pages: string[];
  /** What the tokens would cost at list prices, when the program says; null otherwise. Nothing is charged on a plan. */
  listPriceUsd: number | null;
}

/** Asks an AI one question. Replaced by a stand-in in tests. */
export type AskAi = (request: AiRequest) => Promise<AiAnswer>;

/** How a runner is started; tests replace the program with a stand-in this way. */
export interface RunOptions {
  /** The program, and arguments placed before the app's own. */
  command?: { file: string; args: string[] };
  timeoutMs?: number;
}

export const RUN_TIMEOUT_MS = 10 * 60_000;

export interface ProgramRun {
  file: string;
  args: readonly string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  /** Given to the program on standard input: a prompt must never pass through a shell or a command line. */
  input: string;
  timeoutMs: number;
  /** What people call the program, for messages. */
  title: string;
}

/**
 * Runs a program to its end and hands over every line of JSON it prints. When `onEvent`
 * returns an error the program is stopped at once and the run rejects with it. Resolves
 * with the end of what the program wrote to standard error.
 */
export function runJsonLines(run: ProgramRun, onEvent: (event: unknown) => Error | null): Promise<string> {
  return new Promise((resolve, reject) => {
    const child: ChildProcess = spawn(run.file, [...run.args], { cwd: run.cwd, env: run.env, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    let settled = false;
    const settle = (error: Error | null): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error === null) {
        resolve(errors);
        return;
      }
      child.kill();
      reject(error);
    };
    const timer = setTimeout(() => settle(new Error(`${run.title} took too long to answer; try again`)), run.timeoutMs);

    let rest = "";
    let errors = "";
    const readLine = (line: string): void => {
      if (settled || line.trim() === "") return;
      let event: unknown;
      try {
        event = JSON.parse(line);
      } catch {
        return; // Not an event; the program may print notices.
      }
      const problem = onEvent(event);
      if (problem !== null) settle(problem);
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
    child.on("error", (error) => settle(new Error(`${run.title} could not be started: ${error.message}`)));
    child.on("close", () => {
      readLine(rest);
      settle(null);
    });

    // The program may exit before reading everything; its own error is the one to report.
    child.stdin?.on("error", () => undefined);
    child.stdin?.end(run.input);
  });
}
