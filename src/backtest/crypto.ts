/**
 * How every crypto strategy, with every combination of its settings, would have done.
 *
 * Coins that no longer trade are part of the test: leaving them out would show only the
 * survivors. Signals use the close, orders the next open, and each side pays its cost.
 * What it cannot know: a coin's total value in the past (not free anywhere), and its
 * volume outside Binance, for which a lower limit on Binance stands in.
 */

import type { CryptoConfig } from "../config.ts";
import { type CoinHistory, dayNumber, dayText } from "../core/coin-history.ts";
import { advance, type CryptoTrade, emptyAccount } from "../engine/crypto-account.ts";
import { bitcoinSwitch, everyCombination, type Market, settingsKey, STRATEGIES, type StrategyDef, type StrategyId } from "../engine/crypto-strategies.ts";

export interface PastResult {
  /** Change of the money over the whole test, in percent. */
  netPct: number;
  /** The same per year. */
  yearPct: number;
  /** Deepest fall from a peak, in percent, below zero. */
  worstFallPct: number;
  sharpe: number;
  /** Null without trades. */
  winPct: number | null;
  trades: number;
  /** Change since the later start date, in percent. */
  recentPct: number;
  /** Days a trade usually lasted (the middle one), all of them and the winners alone. */
  typicalDays: number | null;
  winnerDays: number | null;
}

export interface CryptoBacktest {
  version: number;
  from: string;
  recentFrom: string;
  to: string;
  ranAt: number;
  /** Altcoins with enough history, and how many of them no longer trade. */
  coins: number;
  gone: number;
  /** What it was run with; the page says so when the settings have changed since. */
  setup: { maxCoins: number; bitcoinCostPct: number; altcoinCostPct: number; minBinanceVolume: number; minHistoryDays: number };
  /** Buying Bitcoin on the first day and doing nothing. */
  hold: PastResult;
  /** By strategy, then by settings key. */
  results: Partial<Record<StrategyId, Record<string, PastResult>>>;
  /** The altcoin strategies again, buying only while the Bitcoin switch is on. */
  withSwitch: Partial<Record<StrategyId, Record<string, PastResult>>>;
}

export const CRYPTO_BACKTEST_VERSION = 1;

export const setupOf = (c: CryptoConfig): CryptoBacktest["setup"] => ({
  maxCoins: c.maxCoins,
  bitcoinCostPct: c.bitcoinCostPct,
  altcoinCostPct: c.altcoinCostPct,
  minBinanceVolume: c.backtest.minBinanceVolume,
  minHistoryDays: c.minHistoryDays,
});

const middle = (values: readonly number[]): number | null => {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const half = sorted.length >> 1;
  return sorted.length % 2 === 1 ? (sorted[half] as number) : ((sorted[half - 1] as number) + (sorted[half] as number)) / 2;
};

/** `values[0]` is the starting money, then one value per day; `recentAt` is the place the later period starts from. */
export function summarize(values: readonly number[], recentAt: number, trades: readonly CryptoTrade[], open: readonly { pct: number }[]): PastResult {
  const first = values[0] as number;
  const last = values[values.length - 1] as number;
  const days = values.length - 1;
  let peak = first;
  let worst = 0;
  const changes: number[] = [];
  for (let i = 1; i < values.length; i++) {
    const v = values[i] as number;
    changes.push(v / (values[i - 1] as number) - 1);
    peak = Math.max(peak, v);
    worst = Math.min(worst, v / peak - 1);
  }
  const mean = changes.reduce((a, b) => a + b, 0) / changes.length;
  const spread = Math.sqrt(changes.reduce((a, b) => a + (b - mean) ** 2, 0) / Math.max(1, changes.length - 1));
  const results = [...trades, ...open].map((t) => t.pct);
  return {
    netPct: (last / first - 1) * 100,
    yearPct: ((last / first) ** (365 / days) - 1) * 100,
    worstFallPct: worst * 100,
    // Crypto trades every day of the year.
    sharpe: spread === 0 ? 0 : (mean / spread) * Math.sqrt(365),
    winPct: results.length === 0 ? null : (results.filter((r) => r > 0).length / results.length) * 100,
    trades: results.length,
    recentPct: (last / (values[recentAt] as number) - 1) * 100,
    typicalDays: middle(trades.map((t) => t.exitedDay - t.enteredDay)),
    winnerDays: middle(trades.filter((t) => t.pct > 0).map((t) => t.exitedDay - t.enteredDay)),
  };
}

export function runVersion(def: StrategyDef, settings: Readonly<Record<string, string>>, market: Market, config: CryptoConfig, toDay: number, switchOn: ((day: number) => boolean) | null): PastResult {
  const startDay = dayNumber(Date.parse(config.backtest.from));
  const recentDay = dayNumber(Date.parse(config.backtest.recentFrom));
  const values = [1];
  const alt = def.group === "altcoin";
  // The close before the first day gives the first orders, so its value (still all cash) is not part of the test.
  const account = advance(emptyAccount(startDay - 2), def.build(settings, market), market, toDay, {
    slots: alt ? config.maxCoins : 1,
    costPct: alt ? config.altcoinCostPct : config.bitcoinCostPct,
    ...(switchOn === null ? {} : { allowed: switchOn }),
    onClose: (value, day) => {
      if (day >= startDay) values.push(value);
    },
  });
  return summarize(values, recentDay - startDay, account.trades, account.positions.map((p) => ({ pct: ((p.units * p.lastPrice) / p.paid - 1) * 100 })));
}

function holdBitcoin(bitcoin: CoinHistory, config: CryptoConfig, toDay: number): PastResult {
  const startDay = dayNumber(Date.parse(config.backtest.from));
  const from = bitcoin.at(startDay);
  const units = (1 - config.bitcoinCostPct / 100) / (bitcoin.bars[from]?.open ?? NaN);
  const values = [1, ...bitcoin.closes.slice(from, bitcoin.at(toDay) + 1).map((c) => units * c)];
  const { winPct: _w, trades: _t, ...rest } = summarize(values, dayNumber(Date.parse(config.backtest.recentFrom)) - startDay, [], []);
  return { ...rest, winPct: null, trades: 1 };
}

/** Runs every version. `breathe` is awaited between them, so a caller can report progress. */
export async function runCryptoBacktest(
  bitcoin: CoinHistory,
  coins: readonly CoinHistory[],
  gone: number,
  config: CryptoConfig,
  now: number,
  breathe: (done: number, total: number) => Promise<void> = async () => {},
): Promise<CryptoBacktest> {
  const toDay = bitcoin.lastDay;
  const startDay = dayNumber(Date.parse(config.backtest.from));
  // The first decision reads a 200-day average, and the switch needs it settled.
  if (bitcoin.at(startDay - 1) < 400) throw new Error("Bitcoin's history does not reach back far enough for this test");
  const market: Market = {
    bitcoin,
    coins,
    eligible: (coin, day) => {
      const i = coin.at(day);
      return i + 1 >= config.minHistoryDays && (coin.bars[i]?.dollars ?? 0) >= config.backtest.minBinanceVolume;
    },
  };
  const on = bitcoinSwitch(bitcoin);
  const results: CryptoBacktest["results"] = {};
  const withSwitch: CryptoBacktest["withSwitch"] = {};
  const jobs = STRATEGIES.flatMap((def) => everyCombination(def).flatMap((s) => (def.group === "altcoin" ? [{ def, s, gated: false }, { def, s, gated: true }] : [{ def, s, gated: false }])));
  let done = 0;
  for (const { def, s, gated } of jobs) {
    const into = gated ? withSwitch : results;
    (into[def.id] ??= {})[settingsKey(def, s)] = runVersion(def, s, market, config, toDay, gated ? on : null);
    await breathe(++done, jobs.length);
  }
  return {
    version: CRYPTO_BACKTEST_VERSION,
    from: config.backtest.from,
    recentFrom: config.backtest.recentFrom,
    to: dayText(toDay),
    ranAt: now,
    coins: coins.length,
    gone,
    setup: setupOf(config),
    hold: holdBitcoin(bitcoin, config, toDay),
    results,
    withSwitch,
  };
}
