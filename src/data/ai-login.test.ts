import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";

import { equal } from "../core/testing.ts";
import { AI_PROGRAMS, type AiProgram, createAiLogins } from "./ai-login.ts";

describe("createAiLogins", () => {
  const dir = mkdtempSync(join(tmpdir(), "ai-login-test-"));
  after(() => rmSync(dir, { recursive: true, force: true }));

  /** A stand-in program: "status" reads a file that "login" writes, and `login` says what a login does. */
  const standIn = (id: string, login: string): AiProgram => {
    const file = join(dir, `${id}.mjs`);
    const kept = JSON.stringify(join(dir, `${id}.txt`));
    writeFileSync(file, `import { existsSync, writeFileSync } from "node:fs";
      const signIn = () => writeFileSync(${kept}, "x");
      if (process.argv[2] === "status") console.log(existsSync(${kept}) ? "yes" : "no");
      else { ${login} }`);
    return {
      find: () => process.execPath,
      env: (env) => env,
      statusArguments: [file, "status"],
      loginArguments: [file, "login"],
      describe: (out) => {
        if (out.trim() !== "yes") throw new Error("Nobody is signed in.");
        return "Signed in";
      },
      notInstalled: "Not here",
    };
  };
  const hangs = "setInterval(() => {}, 1000);";
  const settled = async (read: () => Promise<{ state: string; message: string }>) => {
    for (let i = 0; i < 200; i++) {
      const now = await read();
      if (now.state !== "waiting") return now;
      await new Promise((r) => setTimeout(r, 25));
    }
    throw new Error("still waiting");
  };

  it("goes from signed out, through waiting, to signed in", async () => {
    const logins = createAiLogins({ ...AI_PROGRAMS, codex: standIn("works", "setTimeout(signIn, 150);") });
    equal(await logins.status("codex"), { state: "out", message: "Nobody is signed in." });
    equal((await logins.start("codex")).state, "waiting");
    equal(await settled(() => logins.status("codex")), { state: "in", message: "Signed in" });
  });

  it("says when a login came to nothing, until the next try", async () => {
    const logins = createAiLogins({ ...AI_PROGRAMS, claude: standIn("fails", "process.exit(1);") });
    await logins.start("claude");
    equal(await settled(() => logins.status("claude")), { state: "out", message: "The login was not finished. Nobody is signed in." });
  });

  it("can be cancelled, without calling that a problem, and gives up by itself", async () => {
    const logins = createAiLogins({ claude: standIn("a", hangs), codex: standIn("b", hangs) }, 300);
    await logins.start("claude");
    await logins.start("codex");
    equal(await logins.cancel("claude"), { state: "out", message: "Nobody is signed in." });
    equal(await settled(() => logins.status("codex")), { state: "out", message: "The login was not finished. Nobody is signed in." });
  });

  it("opens one login page, however often the button is pressed", async () => {
    const log = JSON.stringify(join(dir, "starts.txt"));
    const logins = createAiLogins({ ...AI_PROGRAMS, codex: standIn("once", `const fs = await import("node:fs"); fs.appendFileSync(${log}, "x"); setTimeout(signIn, 150);`) });
    await Promise.all([logins.start("codex"), logins.start("codex")]);
    await settled(() => logins.status("codex"));
    const { readFileSync } = await import("node:fs");
    equal(readFileSync(join(dir, "starts.txt"), "utf8"), "x");
  });

  it("says when the program is not on this computer, and starts nothing", async () => {
    const logins = createAiLogins({ ...AI_PROGRAMS, codex: { ...standIn("none", hangs), find: () => null } });
    equal(await logins.start("codex"), { state: "missing", message: "Not here" });
  });
});
