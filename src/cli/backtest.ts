/**
 * Runs the small technical backtest and saves it for the dashboard.
 *
 * Usage: npm run backtest [-- --symbols 150] [--dip]   (--dip: the correction list's rules)
 *
 * The universe is chosen WITHOUT the trend or growth filters: picking stocks
 * because they are in an uptrend today and then testing a trend strategy on them
 * would mostly measure the selection. Size and liquidity are the only criteria.
 */

import { type BacktestSymbol, runBacktest } from "../backtest/engine.ts";
import { TradingViewProvider } from "../data/tradingview.ts";
import { mapLimit } from "../pipeline/scan.ts";
import { loadConfig, loadEnv } from "../settings.ts";
import { strategyPaths, writeJsonAtomic } from "../store/files.ts";

/** About two years: one year of indicator warm-up and one year of testing. */
const HISTORY_BARS = 520;

function argValue(flag: string, fallback: number): number {
  const i = process.argv.indexOf(flag);
  if (i < 0) return fallback;
  const value = Number(process.argv[i + 1]);
  if (!Number.isInteger(value) || value < 10 || value > 500) throw new Error(`${flag} must be an integer from 10 to 500`);
  return value;
}

const f = (x: number | null, dp = 2, suffix = ""): string => (x === null ? "n/a" : `${x.toFixed(dp)}${suffix}`);

async function main(): Promise<void> {
  loadEnv();
  const config = loadConfig();
  const count = argValue("--symbols", 150);
  const strategy = process.argv.includes("--dip") ? "dip" : "momentum";
  const saveTo = strategyPaths(strategy).backtest;
  const provider = new TradingViewProvider();

  try {
    console.log(`Fetching the ${count} largest liquid US stocks (no trend or growth filter)`);
    const universe = await provider.screen({
      minPrice: config.hardFilters.minPrice,
      minAvgVolume: config.hardFilters.minAvgVolume,
      minMarketCap: 2_000_000_000,
      requireAboveSma: [],
      limit: count,
    });

    const benchmark = await provider.history(config.regime.symbol, HISTORY_BARS);
    let failed = 0;
    const loaded = await mapLimit(universe, 8, async (fundamentals): Promise<BacktestSymbol | null> => {
      try {
        const bars = await provider.history(fundamentals.providerSymbol, HISTORY_BARS);
        return { symbol: fundamentals.symbol, industry: fundamentals.industry, sector: fundamentals.sector, bars };
      } catch {
        failed += 1;
        return null;
      }
    });
    const symbols = loaded.filter((s): s is BacktestSymbol => s !== null);
    console.log(`Loaded ${symbols.length} symbols${failed > 0 ? ` (${failed} failed)` : ""}; simulating`);

    const result = runBacktest(symbols, benchmark, config, strategy);
    writeJsonAtomic(saveTo, { ...result, generatedAt: Date.now() });

    const s = result.strategy;
    const b = result.benchmark;
    console.log(`\nTest window ${result.from} to ${result.to}, ${result.symbols} symbols\n`);
    console.log(`  ${"".padEnd(22)}${"strategy".padStart(12)}${"buy & hold".padStart(12)}`);
    const line = (label: string, a: string, c: string): void => console.log(`  ${label.padEnd(22)}${a.padStart(12)}${c.padStart(12)}`);
    line("Total return", f(s.totalReturnPct, 1, "%"), f(b.totalReturnPct, 1, "%"));
    line("Annualised (CAGR)", f(s.cagrPct, 1, "%"), f(b.cagrPct, 1, "%"));
    line("Worst drawdown", f(s.drawdown.maxDrawdown * 100, 1, "%"), f(b.drawdown.maxDrawdown * 100, 1, "%"));
    line("Sharpe", f(s.sharpe), f(b.sharpe));
    line("Sortino", f(s.sortino), f(b.sortino));
    line("Volatility", f(s.annualisedVolatilityPct, 1, "%"), f(b.annualisedVolatilityPct, 1, "%"));

    console.log(`\n  Trades ${s.trades}, win rate ${f(s.winRatePct, 0, "%")}, expectancy ${f(s.expectancyR, 2, "R")}, ` +
      `profit factor ${f(s.profitFactor)}, average hold ${f(s.averageHoldingDays, 1, " days")}`);
    console.log(`  Invested ${result.exposurePct.toFixed(0)}% of days; ${result.cancelledEntries} entries cancelled at the open`);

    const sig = s.significance;
    console.log(
      `  Evidence: ${sig.verdict.replace("-", " ")}` +
        (sig.pValue === null ? "" : ` (p = ${sig.pValue.toFixed(3)}, ${sig.trades} trades` +
          (sig.tradesNeeded === null ? ")" : `, about ${sig.tradesNeeded} needed for this edge to be clear)`)),
    );

    console.log("\nRead with care:");
    for (const caveat of result.caveats) console.log(`  - ${caveat}`);
    console.log(`\nSaved ${saveTo}`);
  } finally {
    await provider.close();
  }
}

try {
  await main();
} catch (error) {
  console.error(`backtest failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}
