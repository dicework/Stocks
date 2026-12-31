/**
 * JSON file storage under data/.
 *
 * Plain files instead of a database on purpose: the project sits in a synced cloud
 * folder, where SQLite's locking is not safe, and the volumes are tiny (one scan a
 * day, a journal of trades). Every write goes to a temporary file first and is then
 * renamed over the target, so a crash or a sync mid-write never leaves half a file.
 */

import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const DATA_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "data");

const SCAN_DIR = join(DATA_DIR, "scans");
const DIP_SCAN_DIR = join(DATA_DIR, "dip-scans");

export const paths = {
  latestScan: join(DATA_DIR, "latest-scan.json"),
  scan: (isoDate: string): string => join(SCAN_DIR, `${isoDate}.json`),
  journal: join(DATA_DIR, "journal.json"),
  portfolio: join(DATA_DIR, "portfolio.json"),
  backtest: join(DATA_DIR, "backtest.json"),
  /** Which computer is running the dashboard; see lock.ts. */
  serverLock: join(DATA_DIR, "server.lock"),
  /** Jev's answers for articles it has read, so each article is read only once. */
  jevArticles: join(DATA_DIR, "jev-articles.json"),
  /** The connected broker's shares, refreshed weekly or when the account's server changes. */
  mt5Symbols: join(DATA_DIR, "mt5-symbols.json"),
  /** Every Claude review made, kept apart from the scans so a new scan does not erase them. */
  claudeReviews: join(DATA_DIR, "claude-reviews.json"),
  /** The correction list's own scans, paper record and backtest, kept apart from the momentum list's. */
  latestDipScan: join(DATA_DIR, "dip-scan.json"),
  dipScan: (isoDate: string): string => join(DIP_SCAN_DIR, `${isoDate}.json`),
  dipJournal: join(DATA_DIR, "dip-journal.json"),
  dipBacktest: join(DATA_DIR, "dip-backtest.json"),
  /** The Corrections account's own positions, apart from portfolio.json (the Momentum account's). */
  dipPortfolio: join(DATA_DIR, "dip-portfolio.json"),
  /** Every stock Jev's news check read, followed for 10 and 20 sessions after its scan, bought or not. */
  jevFollowUp: join(DATA_DIR, "jev-followup.json"),
  /** The Trends tab: its latest scan, Claude's reviews and summaries, the owner's positions, label changes and paper record. */
  trendScan: join(DATA_DIR, "trend-scan.json"),
  trendReviews: join(DATA_DIR, "trend-reviews.json"),
  trendSummaries: join(DATA_DIR, "trend-summaries.json"),
  /** Who each reviewed company is connected to. */
  trendConnections: join(DATA_DIR, "trend-connections.json"),
  trendPortfolio: join(DATA_DIR, "trend-portfolio.json"),
  trendLog: join(DATA_DIR, "trend-log.json"),
  trendPaper: join(DATA_DIR, "trend-paper.json"),
  /** The Gold mines tab: its latest search and its paper record. */
  goldScan: join(DATA_DIR, "gold-scan.json"),
  goldPaper: join(DATA_DIR, "gold-paper.json"),
  /** The Crypto side: its latest scan, the candles behind it, the paper record, past results and what was chosen on the page. */
  cryptoScan: join(DATA_DIR, "crypto-scan.json"),
  cryptoCandles: join(DATA_DIR, "crypto-candles.json"),
  cryptoPaper: join(DATA_DIR, "crypto-paper.json"),
  cryptoBacktest: join(DATA_DIR, "crypto-backtest.json"),
  cryptoChoices: join(DATA_DIR, "crypto-choices.json"),
  /** Claude's own month of paper trading, and its daily summaries. */
  claudePaper: join(DATA_DIR, "claude-paper.json"),
  claudePaperDir: join(DATA_DIR, "claude-paper"),
  /** The daily reports, one page per trading day, and what each leaves for the next. */
  reportDir: join(DATA_DIR, "reports"),
  dailyReports: join(DATA_DIR, "daily-reports.json"),
};

interface StrategyPaths {
  latestScan: string;
  scan: (isoDate: string) => string;
  /** The folder the dated scans are in. */
  scanDir: string;
  journal: string;
  backtest: string;
  portfolio: string;
}

/** Where one strategy's latest scan, dated scans, paper record, backtest and account's positions live. */
export function strategyPaths(strategy: "momentum" | "dip"): StrategyPaths {
  return strategy === "dip"
    ? { latestScan: paths.latestDipScan, scan: paths.dipScan, scanDir: DIP_SCAN_DIR, journal: paths.dipJournal, backtest: paths.dipBacktest, portfolio: paths.dipPortfolio }
    : { latestScan: paths.latestScan, scan: paths.scan, scanDir: SCAN_DIR, journal: paths.journal, backtest: paths.backtest, portfolio: paths.portfolio };
}

export function readJson<T>(path: string, fallback: T): T {
  if (!existsSync(path)) return fallback;
  const text = readFileSync(path, "utf8");
  try {
    return JSON.parse(text) as T;
  } catch (error) {
    throw new Error(`Corrupt JSON in ${path}: ${String(error)}`);
  }
}

export function writeJsonAtomic(path: string, value: unknown): void {
  writeTextAtomic(path, `${JSON.stringify(value, null, 2)}\n`);
}

export function writeTextAtomic(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, text, "utf8");
  try {
    withFileRetry(() => renameSync(tmp, path));
  } catch (error) {
    rmSync(tmp, { force: true });
    throw error;
  }
}

/** Errors a sync client (Google Drive, OneDrive) causes while it holds a file for a moment. */
const HELD_BY_SYNC = new Set(["EPERM", "EBUSY", "EACCES"]);
const RETRIES = 20;
const RETRY_MS = 100;

/**
 * Runs a file operation, retrying for about two seconds while a sync client holds
 * the file. Seen in practice: Google Drive refusing to let the lock be deleted just
 * after it was rewritten. Any other error, or one that outlasts the retries, is thrown.
 */
export function withFileRetry<T>(operation: () => T, retries: number = RETRIES): T {
  for (let attempt = 0; ; attempt++) {
    try {
      return operation();
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (attempt >= retries || code === undefined || !HELD_BY_SYNC.has(code)) throw error;
      // A synchronous pause: callers are synchronous by design, so a write never interleaves with another.
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, RETRY_MS);
    }
  }
}
