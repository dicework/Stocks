/**
 * Updates the paper-trading journal with the latest daily bars and prints it.
 *
 * Usage: npm run journal            the momentum list's paper record
 *        npm run journal -- --dip   the correction list's
 */

import { loadFollowUp, loadJournal, refreshFollowUp, refreshJournal } from "../app.ts";
import { configFor } from "../config.ts";
import { TradingViewProvider } from "../data/tradingview.ts";
import { type FollowUpSummary, type GroupSummary, summarizeFollowUp } from "../journal/followup.ts";
import { journalReport } from "../journal/report.ts";
import { loadConfig, loadEnv } from "../settings.ts";
import { strategyPaths, writeJsonAtomic } from "../store/files.ts";
import { assertNotRunningElsewhere } from "../store/lock.ts";

const usd = (x: number): string => `${x < 0 ? "-" : ""}$${Math.abs(x).toFixed(2)}`;
const signed = (x: number, unit: "$" | "%" = "$"): string =>
  unit === "$" ? `${x > 0 ? "+" : ""}${usd(x)}` : `${x > 0 ? "+" : ""}${x.toFixed(1)}%`;
const date = (ms: number | null): string => (ms === null ? "" : new Date(ms).toISOString().slice(0, 10));

const VERDICTS = {
  "too-few": "too few stocks to tell yet",
  worse: "flagged stocks did worse than cleared ones, more than chance would explain",
  "no-difference": "no clear difference between flagged and cleared stocks",
  better: "flagged stocks did better than cleared ones, more than chance would explain",
};

const versusMarket = (g: GroupSummary): string => `${g.n} stocks, ${g.meanExcessPct === null ? "–" : signed(g.meanExcessPct, "%")} vs market`;

function printFollowUp(summary: FollowUpSummary): void {
  console.log(`\nDid Jev's warnings come true? Every stock its news check read (${summary.observations}), compared with the market:`);
  for (const h of summary.horizons) {
    const { flagged, clear, no_headlines: none } = h.groups;
    console.log(`  After ${h.sessions} sessions: flagged ${versusMarket(flagged)}; clear ${versusMarket(clear)}; no news ${versusMarket(none)}`);
    const gap = h.differencePct === null ? "" : ` (${signed(h.differencePct, "%")} flagged minus clear)`;
    console.log(`    ${VERDICTS[h.verdict]}${gap}`);
  }
  if (summary.waiting > 0) console.log(`  ${summary.waiting} stocks are still waiting for their sessions to pass; ${summary.unpriced} could not be priced`);
}

async function main(): Promise<void> {
  loadEnv();
  assertNotRunningElsewhere();
  const config = loadConfig();
  const strategy = process.argv.includes("--dip") ? "dip" : "momentum";
  const provider = new TradingViewProvider();
  try {
    const { journal, errors } = await refreshJournal(loadJournal(config, strategy), provider, config, (m) => console.log(m));
    writeJsonAtomic(strategyPaths(strategy).journal, journal);
    for (const e of errors) console.log(`could not update ${e}`);
    await refreshFollowUp(provider, config, (m) => console.log(m));

    const report = journalReport(journal, configFor(config, strategy).risk);
    const change = report.realizedEquity - report.startingEquity;
    console.log(`\nEvery buy idea, a measure of the signals rather than an account: ${signed(change)} realised`);
    const a = report.account;
    console.log(
      `Within the account's limits (${usd(a.startingEquity)}): ${signed(a.realizedPnl)} realised ` +
        `(${signed((a.realizedPnl / a.startingEquity) * 100, "%")}), ${a.openPositions} open at ${signed(a.unrealizedPnl)}, ` +
        `${a.openRiskPct.toFixed(1)}% of the account at risk; ${a.taken.length} orders taken, ${a.skipped.length} skipped`,
    );
    const skipped = new Map(a.skipped.map((s) => [s.id, s.reason]));

    console.log(`\nLive (${report.live.length})`);
    for (const { position: p, unrealizedPnl, unrealizedR } of report.live) {
      const state =
        p.status === "pending"
          ? `pending entry at next open, max ${usd(p.maxEntry)}`
          : `in at ${usd(p.entryPrice ?? 0)} on ${date(p.entryTime)}, now ${usd(p.markPrice ?? 0)} ` +
            `(${unrealizedR === null ? "" : `${unrealizedR >= 0 ? "+" : ""}${unrealizedR.toFixed(2)}R, `}${usd(unrealizedPnl ?? 0)})`;
      const outside = skipped.get(p.id);
      console.log(`  ${p.symbol.padEnd(6)} ${p.shares} sh, stop ${usd(p.stop)}, target ${usd(p.target)}: ${state}${outside ? ` [not in the account: ${outside}]` : ""}`);
    }

    if (report.clusters.length > 0) {
      console.log("\nOpen trades that tend to move together (risk to the stop, % of the account):");
      for (const c of report.clusters) {
        console.log(
          `  ${`${c.name} (${c.kind})`.padEnd(44)} all ideas ${c.all.positions}, ${c.all.riskPct.toFixed(1)}%; ` +
            `in the account ${c.account.positions}, ${c.account.riskPct.toFixed(1)}%`,
        );
      }
    }

    console.log(`\nClosed (${report.closed.length}), cancelled ${report.cancelled}`);
    for (const p of report.closed.slice(0, 15)) {
      console.log(
        `  ${p.symbol.padEnd(6)} ${date(p.entryTime)} -> ${date(p.exitTime)} ${String(p.exitReason).padEnd(10)} ` +
          `${(p.r ?? 0) >= 0 ? "+" : ""}${(p.r ?? 0).toFixed(2)}R ${usd(p.netPnl ?? 0)}${skipped.has(p.id) ? " [not in the account]" : ""}`,
      );
    }

    const perf = report.performance;
    if (perf !== null) {
      console.log(
        `\n  Win rate ${perf.winRatePct?.toFixed(0)}%, expectancy ${perf.expectancyR?.toFixed(2)}R, ` +
          `evidence: ${perf.significance.verdict.replace("-", " ")} (${perf.trades} trades)`,
      );
    }
    if (report.layers.length > 0) {
      console.log("\nDo the model layers help? Mean R of closed trades by what each said at signal time:");
      for (const l of report.layers) {
        console.log(`  ${l.layer.padEnd(5)} ${l.group.padEnd(16)} ${String(l.trades).padStart(3)} trades  ${l.meanR >= 0 ? "+" : ""}${l.meanR.toFixed(2)}R  ${l.winRatePct.toFixed(0)}% wins`);
      }
    }

    printFollowUp(summarizeFollowUp(loadFollowUp().lists[strategy], configFor(config, strategy).funnel));
  } finally {
    await provider.close();
  }
}

try {
  await main();
} catch (error) {
  console.error(`journal failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}
