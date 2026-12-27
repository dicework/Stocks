/**
 * One computer at a time.
 *
 * The project can live in a synced folder (Google Drive, OneDrive, Dropbox) that
 * several computers open. Two dashboards writing the same paper journal would
 * overwrite each other's work through the sync, so the server claims
 * `data/server.lock` and refreshes the claim while it runs; another computer that
 * sees a fresh claim refuses to start. A claim that stops being refreshed (a crash
 * or a power cut) is abandoned after LOCK_STALE_MS and can be taken over.
 */

import { existsSync, unlinkSync } from "node:fs";
import { hostname } from "node:os";

import { paths, readJson, withFileRetry, writeJsonAtomic } from "./files.ts";

export interface ServerLock {
  host: string;
  pid: number;
  startedAt: number;
  heartbeatAt: number;
}

/** How often a running dashboard refreshes its claim. */
export const LOCK_HEARTBEAT_MS = 2 * 60_000;
/** A claim not refreshed for this long is abandoned: five missed refreshes. */
export const LOCK_STALE_MS = 10 * 60_000;

/** The fresh claim of another computer that stops `host` from running, or null when it may run. */
export function holderElsewhere(lock: ServerLock | null, host: string, now: number): ServerLock | null {
  if (lock === null || lock.host.toLowerCase() === host.toLowerCase()) return null;
  return now - lock.heartbeatAt < LOCK_STALE_MS ? lock : null;
}

export function readLock(): ServerLock | null {
  try {
    const raw = readJson<Partial<ServerLock> | null>(paths.serverLock, null);
    if (raw === null || typeof raw.host !== "string" || typeof raw.pid !== "number" || typeof raw.heartbeatAt !== "number") return null;
    return { host: raw.host, pid: raw.pid, startedAt: raw.startedAt ?? raw.heartbeatAt, heartbeatAt: raw.heartbeatAt };
  } catch {
    return null;
  }
}

/** Stops anything that writes data/ while the dashboard runs on another computer. */
export function assertNotRunningElsewhere(now: number = Date.now()): void {
  const other = holderElsewhere(readLock(), hostname(), now);
  if (other !== null) {
    throw new Error(
      `The dashboard is running on ${other.host} (last seen ${new Date(other.heartbeatAt).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" })}). ` +
        "Stop it there first, then give the sync a minute.",
    );
  }
}

export function claimLock(now: number = Date.now()): ServerLock {
  assertNotRunningElsewhere(now);
  const lock: ServerLock = { host: hostname(), pid: process.pid, startedAt: now, heartbeatAt: now };
  writeJsonAtomic(paths.serverLock, lock);
  return lock;
}

export function refreshLock(lock: ServerLock, now: number = Date.now()): ServerLock {
  const next = { ...lock, heartbeatAt: now };
  writeJsonAtomic(paths.serverLock, next);
  return next;
}

/**
 * Removes the claim, but only while it is still this process's own. Never throws:
 * it runs on the way out, where an error would end the process with the claim in
 * place. If the file cannot be removed it is marked stale, so no computer waits for it.
 */
export function releaseLock(lock: ServerLock): void {
  const current = readLock();
  if (current === null || current.host !== lock.host || current.pid !== lock.pid || !existsSync(paths.serverLock)) return;
  try {
    withFileRetry(() => unlinkSync(paths.serverLock));
  } catch (error) {
    try {
      writeJsonAtomic(paths.serverLock, { ...lock, heartbeatAt: 0 });
    } catch {
      // Nothing more can be done from here; the claim goes stale in LOCK_STALE_MS.
    }
    console.error(`Could not remove ${paths.serverLock} (${error instanceof Error ? error.message : String(error)}); marked it stale instead.`);
  }
}
