/**
 * Runs the Trends scan and prints the daily report; it is also saved in data/reports.
 *
 * Usage: npm run daily
 * Best run in the morning after a US session, before the next one opens.
 */

import { runDailyReport } from "../app-daily.ts";
import { TradingViewProvider } from "../data/tradingview.ts";
import { loadConfig, loadEnv } from "../settings.ts";
import { assertNotRunningElsewhere } from "../store/lock.ts";

async function main(): Promise<void> {
  loadEnv();
  assertNotRunningElsewhere();
  const provider = new TradingViewProvider();
  try {
    // Progress goes to stderr, so the output is the report and nothing else.
    const { text, file } = await runDailyReport(loadConfig(), provider, (m) => console.error(`  ${m}`));
    console.log(text);
    console.log(`Saved as ${file}`);
  } finally {
    await provider.close();
  }
}

main().catch((error: unknown) => {
  console.error(`The daily report failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
