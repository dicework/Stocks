import { describe, it } from "node:test";

import { equal } from "../core/testing.ts";
import { holderElsewhere, LOCK_STALE_MS, type ServerLock } from "./lock.ts";

const NOW = Date.UTC(2026, 8, 23, 12);
const lock = (host: string, ageMs: number): ServerLock => ({ host, pid: 42, startedAt: NOW - ageMs, heartbeatAt: NOW - ageMs });

describe("holderElsewhere", () => {
  it("blocks while another computer's claim is fresh", () => {
    equal(holderElsewhere(lock("MacBook", 60_000), "OFFICE-PC", NOW)?.host, "MacBook");
  });

  it("lets a computer take over an abandoned claim", () => {
    equal(holderElsewhere(lock("MacBook", LOCK_STALE_MS), "OFFICE-PC", NOW), null);
  });

  it("never blocks the computer that holds the claim, whatever the case of its name", () => {
    equal(holderElsewhere(lock("office-pc", 0), "OFFICE-PC", NOW), null);
    equal(holderElsewhere(null, "OFFICE-PC", NOW), null);
  });
});
