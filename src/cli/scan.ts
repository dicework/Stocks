/**
 * Runs the daily scan and prints what to do today.
 *
 * Usage: npm run scan            the momentum list
 *        npm run scan -- --dip   the correction list
 * Best run once the US session has closed (after 16:15 New York time), so the
 * scan works on a finished daily bar.
 */

import { runDailyScan } from "../app.ts";
import { TradingViewProvider } from "../data/tradingview.ts";
import type { Candidate } from "../pipeline/scan.ts";
import { createClients, loadConfig, loadEnv } from "../settings.ts";
import { strategyPaths } from "../store/files.ts";
import { assertNotRunningElsewhere } from "../store/lock.ts";

const log = (message: string): void => console.log(`  ${message}`);
const money = (x: number): string => `$${x.toLocaleString("en-US", { maximumFractionDigits: 0 })}`;

function printCandidate(c: Candidate): void {
  const d = c.decision;
  console.log(`\n  ${c.fundamentals.symbol.padEnd(6)} ${c.fundamentals.name ?? ""}`);
  console.log(`    ${d.headline}`);
  for (const reason of d.reasons.slice(0, 3)) console.log(`    - ${reason}`);
  for (const warning of d.warnings) console.log(`    ! ${warning}`);
}

async function main(): Promise<void> {
  loadEnv();
  assertNotRunningElsewhere();
  const config = loadConfig();
  const clients = createClients(config);
  for (const note of clients.notes) console.log(`note: ${note}`);

  const strategy = process.argv.includes("--dip") ? "dip" : "momentum";
  const provider = new TradingViewProvider();
  try {
    console.log(strategy === "dip" ? "Running the correction scan" : "Running scan");
    const { scan, journalErrors } = await runDailyScan(config, clients, provider, log, undefined, strategy);
    const f = scan.funnel;

    console.log(`\nMarket (${scan.asOfDate}): ${scan.market.symbol} ${scan.market.regime.toUpperCase()}, ` +
      `${scan.market.pctFromSma >= 0 ? "+" : ""}${scan.market.pctFromSma.toFixed(1)}% vs its ${scan.market.smaPeriod}-day average`);
    console.log(
      `Funnel: ${f.screened} screened -> ${f.passedFundamentals} fundamentals -> ${f.analyzed} analysed -> ` +
        `${f.passedTechnical} technical -> ${f.sentToJev} Jev`,
    );
    console.log(`Result: ${f.ready} ready, ${f.watch} watch, ${f.avoid} avoid`);
    console.log(
      `Your account: ${money(scan.portfolioBefore.equity)}, ${scan.portfolioBefore.openPositions} confirmed position(s), ` +
        `open risk ${scan.portfolioBefore.heatPct.toFixed(2)}%`,
    );

    const ready = scan.candidates.filter((c) => c.decision.status === "ready");
    const watch = scan.candidates.filter((c) => c.decision.status === "watch");
    console.log(ready.length > 0 ? "\nREADY" : "\nREADY: nothing today");
    ready.forEach(printCandidate);
    if (watch.length > 0) {
      console.log("\nWATCH (top 5)");
      watch.slice(0, 5).forEach(printCandidate);
    }

    if (scan.errors.length > 0) console.log(`\n${scan.errors.length} symbol(s) skipped on data errors (see the scan file).`);
    for (const e of journalErrors) console.log(`journal: ${e}`);
    if (scan.usage.jevInputTokens > 0) {
      console.log(`\nJev: ${scan.usage.jevInputTokens.toLocaleString()} input tokens`);
    }
    console.log("Claude news review runs on demand: open a stock in the dashboard and press the button.");
    console.log(`\nSaved ${strategyPaths(strategy).latestScan}`);
  } finally {
    await provider.close();
  }
}

try {
  await main();
} catch (error) {
  console.error(`scan failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}
