import { describe, it } from "node:test";

import { equal, throwsMatching } from "../core/testing.ts";
import { withFileRetry } from "./files.ts";

const failing = (code: string): Error => Object.assign(new Error(`${code}: operation not permitted`), { code });

describe("withFileRetry", () => {
  it("waits out a sync client holding the file for a moment", () => {
    let calls = 0;
    const result = withFileRetry(() => {
      calls += 1;
      if (calls < 3) throw failing("EPERM");
      return "done";
    }, 5);
    equal([result, calls], ["done", 3]);
  });

  it("gives up once the file stays held, with the original error", () => {
    let calls = 0;
    throwsMatching(() => withFileRetry(() => { calls += 1; throw failing("EBUSY"); }, 2), /EBUSY/);
    equal(calls, 3);
  });

  it("does not retry an error a wait cannot fix", () => {
    let calls = 0;
    throwsMatching(() => withFileRetry(() => { calls += 1; throw failing("ENOENT"); }, 5), /ENOENT/);
    equal(calls, 1);
  });
});
