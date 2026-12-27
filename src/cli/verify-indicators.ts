/**
 * Reconciles this project's indicator implementations against TradingView's own.
 *
 * For each symbol it pulls TradingView's live values from the scanner, fetches the
 * same symbol's daily bars INCLUDING the session in progress (the scanner's values
 * are live), recomputes everything locally, and reports the relative difference.
 *
 * The live price moves between the two requests, so before comparing, the latest
 * bar's close is aligned to the scanner's close (widening that bar's high/low if
 * needed). Whatever difference remains is then down to the formulas alone.
 *
 * Two groups of symbols:
 *   - long histories, where every indicator has long converged, test the formulas;
 *   - recent listings with only a few months of bars, where each indicator's
 *     starting value still matters, test that it is seeded exactly as TradingView
 *     seeds it.
 *
 * Usage: npm run verify [SYMBOL ...]
 */

import { adx, atr, type Bar, bollinger, ema, macd, rollingMax, rsi, type Series, sma, valueAt } from "../core/indicators.ts";
import { TradingViewProvider } from "../data/tradingview.ts";

const MATURE = ["NASDAQ:AAPL", "NASDAQ:NVDA", "NASDAQ:AMD", "NASDAQ:MSFT", "NYSE:JPM", "NYSE:XOM", "NASDAQ:PLTR", "NYSE:DELL"];
const RECENT = ["NASDAQ:HONA", "NASDAQ:CBRS", "NASDAQ:MDLN", "NASDAQ:SPCX"];

/** Relative differences above this are flagged. */
const TOLERANCE = 0.001;

interface Check {
  label: string;
  column: string;
  ours: (bars: Bar[], closes: number[], last: number) => number | null;
  /** Shown instead of a pass/fail when the two sides define the value differently. */
  note?: string;
  /** With fewer bars than this the value is shown but not judged, for the reason in `note`. */
  judgedFrom?: number;
}

/** The engine analyses nothing with less history than this (see technical.ts requiredBars). */
const ENGINE_MIN_BARS = 252;
const DMI_NOTE = `TradingView seeds DMI differently on short histories; judged from ${ENGINE_MIN_BARS} bars, the engine's minimum`;

const at = (series: Series, last: number): number | null => valueAt(series, last);

const CHECKS: Check[] = [
  { label: "SMA20", column: "SMA20", ours: (_b, c, l) => at(sma(c, 20), l) },
  { label: "SMA50", column: "SMA50", ours: (_b, c, l) => at(sma(c, 50), l) },
  { label: "SMA200", column: "SMA200", ours: (_b, c, l) => at(sma(c, 200), l) },
  { label: "EMA20", column: "EMA20", ours: (_b, c, l) => at(ema(c, 20), l) },
  { label: "EMA50", column: "EMA50", ours: (_b, c, l) => at(ema(c, 50), l) },
  { label: "RSI14", column: "RSI", ours: (_b, c, l) => at(rsi(c, 14), l) },
  { label: "ATR14", column: "ATR", ours: (b, _c, l) => at(atr(b, 14), l) },
  { label: "MACD", column: "MACD.macd", ours: (_b, c, l) => at(macd(c).macd, l) },
  { label: "MACDsig", column: "MACD.signal", ours: (_b, c, l) => at(macd(c).signal, l) },
  { label: "ADX", column: "ADX", ours: (b, _c, l) => at(adx(b, 14).adx, l), note: DMI_NOTE, judgedFrom: ENGINE_MIN_BARS },
  { label: "+DI", column: "ADX+DI", ours: (b, _c, l) => at(adx(b, 14).plusDI, l), note: DMI_NOTE, judgedFrom: ENGINE_MIN_BARS },
  { label: "-DI", column: "ADX-DI", ours: (b, _c, l) => at(adx(b, 14).minusDI, l), note: DMI_NOTE, judgedFrom: ENGINE_MIN_BARS },
  { label: "BBup", column: "BB.upper", ours: (_b, c, l) => at(bollinger(c, 20, 2).upper, l) },
  { label: "BBlow", column: "BB.lower", ours: (_b, c, l) => at(bollinger(c, 20, 2).lower, l) },
  {
    label: "52wHigh",
    column: "price_52_week_high",
    ours: (b, _c, l) => at(rollingMax(b.map((x) => x.high), Math.min(252, b.length)), l),
    note: "TradingView uses 52 calendar weeks; ours uses 252 sessions",
  },
];

async function fetchReference(symbols: string[]): Promise<Map<string, Map<string, number | null>>> {
  const columns = ["close", ...CHECKS.map((c) => c.column)];
  const response = await fetch("https://scanner.tradingview.com/america/scan", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ symbols: { tickers: symbols }, columns }),
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) throw new Error(`scanner HTTP ${response.status}`);
  const body = (await response.json()) as { data?: Array<{ s: string; d: unknown[] }> };
  const out = new Map<string, Map<string, number | null>>();
  for (const row of body.data ?? []) {
    out.set(row.s, new Map(columns.map((c, i) => [c, typeof row.d[i] === "number" && Number.isFinite(row.d[i]) ? (row.d[i] as number) : null])));
  }
  return out;
}

const relativeDiff = (a: number | null, b: number | null): number | null =>
  a === null || b === null || b === 0 ? null : Math.abs(a - b) / Math.abs(b);

function cell(diff: number | null, noted: boolean): string {
  if (diff === null) return "    n/a ";
  const text = `${(diff * 100).toFixed(4)}%`.padStart(8);
  return noted ? `${text}~` : `${text}${diff > TOLERANCE ? "!" : " "}`;
}

async function main(): Promise<void> {
  const requested = process.argv.slice(2);
  const symbols = requested.length > 0 ? requested : [...MATURE, ...RECENT];

  // Two days ahead keeps today's in-progress bar, which the live scanner values include.
  const provider = new TradingViewProvider({ now: () => Date.now() + 2 * 86_400_000 });
  let compared = 0;
  let flagged = 0;
  const worst = new Map<string, number>();

  try {
    const reference = await fetchReference(symbols);
    console.log(`${"symbol".padEnd(14)} bars ${CHECKS.map((c) => c.label.padStart(8)).join(" ")}`);
    for (const symbol of symbols) {
      const ref = reference.get(symbol);
      if (!ref) {
        console.log(`${symbol.padEnd(14)} no scanner data`);
        continue;
      }
      const bars = await provider.history(symbol, 1000);
      const last = bars.length - 1;
      const live = bars[last];
      const refClose = ref.get("close") ?? null;
      if (live === undefined || refClose === null) {
        console.log(`${symbol.padEnd(14)} missing bars or reference close`);
        continue;
      }
      bars[last] = { ...live, close: refClose, high: Math.max(live.high, refClose), low: Math.min(live.low, refClose) };
      const closes = bars.map((b) => b.close);

      const cells = CHECKS.map((check) => {
        const diff = relativeDiff(check.ours(bars, closes, last), ref.get(check.column) ?? null);
        const noted = check.note !== undefined && (check.judgedFrom === undefined || bars.length < check.judgedFrom);
        if (diff !== null && !noted) {
          compared += 1;
          if (diff > TOLERANCE) flagged += 1;
          worst.set(check.label, Math.max(worst.get(check.label) ?? 0, diff));
        }
        return cell(diff, noted);
      });
      console.log(`${symbol.padEnd(14)} ${String(bars.length).padStart(4)} ${cells.join(" ")}`);
    }

    console.log(`\n${compared} values compared, ${flagged} outside ${(TOLERANCE * 100).toFixed(1)}%.`);
    console.log(`Largest difference per indicator: ${[...worst].map(([k, v]) => `${k} ${(v * 100).toFixed(4)}%`).join(", ")}`);
    for (const note of new Set(CHECKS.flatMap((c) => (c.note ? [`${c.label}: ${c.note}`] : [])))) console.log(`~ ${note}`);
    process.exitCode = flagged > 0 ? 1 : 0;
  } finally {
    await provider.close();
  }
}

await main();
