import { describe, it } from "node:test";

import { DEFAULT_CONFIG } from "../config.ts";
import { dayText } from "../core/coin-history.ts";
import { closeTo, equal, greaterThan, isNull, notNull } from "../core/testing.ts";
import type { CryptoTrade } from "../engine/crypto-account.ts";
import { settingsKey, standardSettings, strategyById } from "../engine/crypto-strategies.ts";
import { coinOf, DAY0, marketOf, wander } from "../engine/crypto-testing.ts";
import { runCryptoBacktest, runVersion, summarize } from "./crypto.ts";

const trade = (pct: number, days: number): CryptoTrade => ({ symbol: "A", enteredDay: 0, exitedDay: days, entryPrice: 1, exitPrice: 1, pct, btcPct: 0, reason: "", strongerThanBtc: null });

describe("Summing up a test", () => {
  it("works out return, yearly return, deepest fall and the later part", () => {
    const values = [1, 2, 1, 1.5, ...new Array<number>(727).fill(1.5)];
    const r = summarize(values, 2, [], []);
    closeTo(r.netPct, 50);
    // 730 days are two years.
    closeTo(r.yearPct, (Math.sqrt(1.5) - 1) * 100);
    closeTo(r.worstFallPct, -50);
    closeTo(r.recentPct, 50);
    isNull(r.winPct);
  });

  it("works out the Sharpe ratio over 365 days a year", () => {
    // Daily changes of +10% and 0%: mean 5%, sample deviation sqrt(0.005).
    closeTo(summarize([1, 1.1, 1.1], 0, [], []).sharpe, (0.05 / Math.sqrt(0.005)) * Math.sqrt(365));
  });

  it("counts open trades in the win rate but not in how long trades last", () => {
    const r = summarize([1, 1], 0, [trade(5, 10), trade(-5, 2), trade(-1, 4)], [{ pct: 3 }]);
    equal([r.winPct, r.trades, r.typicalDays, r.winnerDays], [50, 4, 4, 10]);
  });
});

describe("Testing the crypto strategies", () => {
  const n = 900;
  const config = { ...DEFAULT_CONFIG.crypto, minHistoryDays: 200, backtest: { from: dayText(DAY0 + 500), recentFrom: dayText(DAY0 + 700), minBinanceVolume: 0 } };
  const bitcoin = coinOf("BTC", wander(n, 9, 0.002));
  const coins = [1, 2, 3].map((s) => coinOf(`C${s}`, wander(n, s, 0.001), (i) => ({ volume: i % 2 === 0 ? 150 : 50 })));

  it("starts with the first day's open, on the signal of the close before", () => {
    // Always above its average from the start: bought at the open of day 500, which is the close of day 499.
    const rising = coinOf("BTC", Array.from({ length: n }, (_, i) => 100 + i));
    const def = strategyById("btc3");
    const r = runVersion(def, standardSettings(def), marketOf(rising), config, DAY0 + n - 1, null);
    closeTo(r.netPct, ((0.9985 * (100 + n - 1)) / 599 - 1) * 100, 8);
  });

  it("holding Bitcoin pays one cost and nothing else", async () => {
    const r = await runCryptoBacktest(bitcoin, coins, 0, config, 0);
    const open = notNull(bitcoin.bars[500]).open;
    closeTo(r.hold.netPct, ((0.9985 * notNull(bitcoin.closes[n - 1])) / open - 1) * 100, 8);
    equal(r.hold.trades, 1);
    equal(Object.keys(r.results).length, 10);
    equal(Object.keys(r.withSwitch).sort(), ["alt1", "alt2", "alt3", "alt4", "alt5"]);
    equal(Object.keys(notNull(r.results.alt5)).length, 144);
    const def = strategyById("alt4");
    equal(settingsKey(def, standardSettings(def)) in notNull(r.withSwitch.alt4), true);
  });

  it("leaves out coins on days with too little volume or history", () => {
    const def = strategyById("alt3");
    const run = (minBinanceVolume: number): number =>
      runVersion(def, standardSettings(def), { bitcoin, coins, eligible: (c, d) => (c.bars[c.at(d)]?.dollars ?? 0) >= minBinanceVolume }, config, DAY0 + n - 1, null).trades;
    equal(run(1e12), 0);
    greaterThan(run(0), 0);
  });
});
