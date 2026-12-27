/**
 * The daily report: a Trends scan, a search outside the themes, the Gold mines scan, and one page about them.
 * It is written to data/reports and shown by `npm run daily`. No Claude, no orders.
 */

import { join } from "node:path";

import { type GoldProvider, runGoldScan } from "./app-gold.ts";
import { loadTrendLog, loadTrendPaper, loadTrendPortfolio, loadTrendScan, runTrendsScan, worldNow } from "./app-trends.ts";
import type { AppConfig } from "./config.ts";
import type { CloseProvider, CompanyFacts, GrowthSearchProvider } from "./data/types.ts";
import { paperReport } from "./journal/trend-paper.ts";
import { type DailyEntry, type DailyGold, dailyReport, outsideThemes, previousEntry } from "./pipeline/daily-report.ts";
import { portfolioReport } from "./portfolio/portfolio.ts";
import { paths, readJson, writeJsonAtomic, writeTextAtomic } from "./store/files.ts";

const DAY = 86_400_000;
/** About a year of trading days. */
const MAX_ENTRIES = 260;

export async function runDailyReport(
  config: AppConfig,
  provider: GoldProvider & GrowthSearchProvider & CloseProvider,
  log: (message: string) => void,
): Promise<{ text: string; file: string }> {
  const view = await runTrendsScan(config, provider, log);
  const scan = loadTrendScan();
  if (scan === null) throw new Error("the scan was not saved");

  let outside: CompanyFacts[] | null = null;
  try {
    outside = outsideThemes(await provider.fastGrowers(config.trends.discovery), config.trends.discovery);
  } catch (error) {
    log(`Could not search outside the themes: ${error instanceof Error ? error.message : String(error)}`);
  }

  let gold: DailyGold | null = null;
  try {
    gold = await runGoldScan(config, provider, log);
  } catch (error) {
    log(`The Gold mines scan failed: ${error instanceof Error ? error.message : String(error)}`);
  }

  const now = Date.now();
  const entries = readJson<{ entries: DailyEntry[] }>(paths.dailyReports, { entries: [] }).entries;
  const previous = previousEntry(entries, scan.asOfDate);
  const today = entries.find((e) => e.asOfDate === scan.asOfDate);
  const since = previous?.at ?? now - 7 * DAY;
  const paper = loadTrendPaper();
  const text = dailyReport(
    {
      scan,
      view,
      changes: loadTrendLog().changes.filter((c) => c.at > since),
      portfolio: portfolioReport(loadTrendPortfolio(config)),
      paper: paper === null ? null : paperReport(paper),
      outside,
      gold,
      world: worldNow(scan, config),
      previous,
      repeated: today !== undefined,
      now,
    },
    config.trends,
  );

  const file = join(paths.reportDir, `${scan.asOfDate}.md`);
  writeTextAtomic(file, text);
  // A failed search keeps what was known, so tomorrow does not call everything new.
  const known = outside?.map((f) => f.providerSymbol) ?? today?.outside ?? previous?.outside ?? [];
  // The first time is kept when a day is repeated: changes are counted from there.
  const entry: DailyEntry = { asOfDate: scan.asOfDate, at: today?.at ?? now, outside: known };
  writeJsonAtomic(paths.dailyReports, { entries: [...entries.filter((e) => e.asOfDate !== scan.asOfDate), entry].slice(-MAX_ENTRIES) });
  return { text, file };
}
