/**
 * Signing in to Claude and Codex from the dashboard, the same way for both.
 *
 * Each company's own program does the work: it opens the company's login page in the
 * owner's browser, waits there and keeps the login. The app starts that program and asks
 * it whether somebody is signed in. It never sees, stores or passes on a password, a code
 * or a token, and it asks the models nothing, so none of a plan is used.
 */

import { type ChildProcess, spawn } from "node:child_process";
import { tmpdir } from "node:os";

import type { AiName } from "./ai.ts";
import { describeSignIn, findClaude, NOT_INSTALLED, subscriptionEnv } from "./claude-code.ts";
import { CODEX_NOT_INSTALLED, codexEnv, describeCodexSignIn, findCodex } from "./codex.ts";

export interface AiStatus {
  /** "waiting": its login page is open. "missing": its program is not on this computer. */
  state: "in" | "out" | "waiting" | "missing";
  message: string;
}

/** One company's program: where it is, and how it is asked. */
export interface AiProgram {
  find: () => string | null;
  env: (env: NodeJS.ProcessEnv) => NodeJS.ProcessEnv;
  statusArguments: readonly string[];
  loginArguments: readonly string[];
  /** The status answer in words. Throws with the reason when nobody is signed in to a plan. Never repeats account details. */
  describe: (stdout: string, stderr: string) => string;
  notInstalled: string;
}

export const AI_PROGRAMS: Readonly<Record<AiName, AiProgram>> = {
  claude: {
    find: () => findClaude(),
    env: subscriptionEnv,
    statusArguments: ["auth", "status"],
    loginArguments: ["auth", "login", "--claudeai"],
    describe: (stdout) => describeSignIn(stdout),
    notInstalled: NOT_INSTALLED,
  },
  codex: {
    find: () => findCodex(),
    env: codexEnv,
    statusArguments: ["login", "status"],
    loginArguments: ["login"],
    describe: describeCodexSignIn,
    notInstalled: CODEX_NOT_INSTALLED,
  },
};

export interface AiLogins {
  status: (name: AiName) => Promise<AiStatus>;
  /**
   * Opens the login page, unless it is open already. Codex forgets the login it had as soon
   * as the page opens, also when the new one is cancelled; Claude keeps it until the new one is done.
   */
  start: (name: AiName) => Promise<AiStatus>;
  cancel: (name: AiName) => Promise<AiStatus>;
  /** Stops every login still waiting, for when the app closes. */
  close: () => void;
}

const LOGIN_TIMEOUT_MS = 10 * 60_000;

export function createAiLogins(programs: Readonly<Record<AiName, AiProgram>> = AI_PROGRAMS, loginTimeoutMs: number = LOGIN_TIMEOUT_MS): AiLogins {
  const waiting = new Map<AiName, ChildProcess>();
  /** Why the last login came to nothing, until the next one starts. */
  const problems = new Map<AiName, string>();

  const status = async (name: AiName): Promise<AiStatus> => {
    if (waiting.has(name)) return { state: "waiting", message: "Finish signing in on the page that opened in your browser." };
    const program = programs[name];
    const file = program.find();
    if (file === null) return { state: "missing", message: program.notInstalled };
    try {
      return { state: "in", message: await ask(file, program) };
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      return { state: "out", message: [problems.get(name), reason].filter(Boolean).join(" ") };
    }
  };

  const start = async (name: AiName): Promise<AiStatus> => {
    const program = programs[name];
    const file = program.find();
    if (waiting.has(name) || file === null) return status(name);
    problems.delete(name);
    const child = spawn(file, [...program.loginArguments], { cwd: tmpdir(), env: program.env(process.env), stdio: "ignore", windowsHide: true, timeout: loginTimeoutMs });
    waiting.set(name, child);
    const finish = (problem: string | null): void => {
      // A login that was cancelled, or replaced by a newer one, has nothing left to say.
      if (waiting.get(name) !== child) return;
      waiting.delete(name);
      if (problem !== null) problems.set(name, problem);
    };
    child.on("error", () => finish("The login could not be started."));
    child.on("close", (code) => finish(code === 0 ? null : "The login was not finished."));
    return status(name);
  };

  const cancel = async (name: AiName): Promise<AiStatus> => {
    const child = waiting.get(name);
    waiting.delete(name);
    child?.kill();
    return status(name);
  };

  const close = (): void => {
    for (const child of waiting.values()) child.kill();
    waiting.clear();
  };

  return { status, start, cancel, close };
}

function ask(file: string, program: AiProgram): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(file, [...program.statusArguments], { cwd: tmpdir(), env: program.env(process.env), stdio: ["ignore", "pipe", "pipe"], windowsHide: true, timeout: 30_000 });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => { stdout += chunk; });
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => { stderr += chunk; });
    child.on("error", (error) => reject(new Error(`The program could not be started: ${error.message}`)));
    child.on("close", () => {
      try {
        resolve(program.describe(stdout, stderr));
      } catch (error) {
        reject(error);
      }
    });
  });
}
