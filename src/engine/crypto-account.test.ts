import { describe, it } from "node:test";

import type { CoinHistory } from "../core/coin-history.ts";
import { closeTo, equal, notNull, throwsMatching } from "../core/testing.ts";
import { advance, emptyAccount } from "./crypto-account.ts";
import { type Entry, type Market, type Rules, STRATEGIES, standardSettings } from "./crypto-strategies.ts";
import { coinOf, DAY0, flat, marketOf, wander } from "./crypto-testing.ts";

/** Buys the given coins at the given closes and sells at the given closes. */
function script(buys: Record<number, Entry[]>, sells: Record<number, CoinHistory[]> = {}): Rules {
  return {
    picksOn: () => true,
    entries: (day, held) => (buys[day - DAY0] ?? []).filter((e) => !held.has(e.coin)),
    exit: (coin, day) => ((sells[day - DAY0] ?? []).includes(coin) ? "test" : null),
    checks: () => [],
  };
}
const BTC = coinOf("BTC", [100, 100, 110, 121, 121, 121]);
const free = { slots: 1, costPct: 0 };

describe("Following a strategy", () => {
  it("fills at the next day's open, never at the close that gave the signal", () => {
    const coin = coinOf("A", [10, 20, 30, 40, 50, 60], (i) => ({ open: [10, 12, 21, 31, 41, 51][i] as number }));
    const account = advance(emptyAccount(DAY0 - 1), script({ 1: [{ coin, stop: null }] }, { 3: [coin] }), marketOf(BTC, [coin]), DAY0 + 5, free);
    const trade = notNull(account.trades[0]);
    equal([trade.enteredDay - DAY0, trade.entryPrice, trade.exitedDay - DAY0, trade.exitPrice], [2, 21, 4, 41]);
    closeTo(trade.pct, (41 / 21 - 1) * 100);
    closeTo(account.value, 41 / 21);
    // Bitcoin opened at 100 on day 2 and at 121 on day 4.
    closeTo(trade.btcPct, 21);
  });

  it("takes the cost on both sides", () => {
    const coin = coinOf("A", flat(6));
    const account = advance(emptyAccount(DAY0 - 1), script({ 0: [{ coin, stop: null }] }, { 2: [coin] }), marketOf(BTC, [coin]), DAY0 + 5, { slots: 1, costPct: 1 });
    closeTo(account.value, 0.99 * 0.99);
    closeTo(account.trades[0]?.pct, (0.99 * 0.99 - 1) * 100);
  });

  it("gives each coin an equal part and leaves the rest when the places are full", () => {
    const [a, b, c] = ["A", "B", "C"].map((s) => coinOf(s, flat(6))) as [CoinHistory, CoinHistory, CoinHistory];
    const account = advance(emptyAccount(DAY0 - 1), script({ 0: [a, b, c].map((coin) => ({ coin, stop: null })) }), marketOf(BTC, [a, b, c]), DAY0 + 3, { slots: 2, costPct: 0 });
    equal(account.positions.map((p) => [p.symbol, p.paid]), [["A", 0.5], ["B", 0.5]]);
  });

  it("sells at the stop during the day, or at the open when the price jumps over it", () => {
    const during = coinOf("A", flat(6, 10), (i) => (i === 2 ? { open: 10, low: 7, close: 9 } : { low: 10 }));
    const gap = coinOf("B", flat(6, 10), (i) => (i === 2 ? { open: 6, low: 5, close: 6 } : { low: 10 }));
    const run = (coin: CoinHistory) => notNull(advance(emptyAccount(DAY0 - 1), script({ 0: [{ coin, stop: 8 }] }), marketOf(BTC, [coin]), DAY0 + 4, free).trades[0]);
    equal([run(during).exitPrice, run(during).exitedDay - DAY0], [8, 2]);
    equal(run(gap).exitPrice, 6);
  });

  it("skips a buy that opens at or below its own stop", () => {
    const coin = coinOf("A", flat(6, 10), (i) => (i === 1 ? { open: 7 } : {}));
    equal(advance(emptyAccount(DAY0 - 1), script({ 0: [{ coin, stop: 8 }] }), marketOf(BTC, [coin]), DAY0 + 4, free).trades.length, 0);
  });

  it("closes a coin at its last price when it stops trading", () => {
    const coin = coinOf("A", [10, 10, 4]);
    const trade = notNull(advance(emptyAccount(DAY0 - 1), script({ 0: [{ coin, stop: null }] }), marketOf(BTC, [coin]), DAY0 + 5, free).trades[0]);
    equal([trade.exitPrice, trade.reason], [4, "it is no longer traded"]);
  });

  it("buys nothing while the switch is off but still follows what it holds", () => {
    const [a, b] = ["A", "B"].map((s) => coinOf(s, flat(6))) as [CoinHistory, CoinHistory];
    const rules = script({ 0: [{ coin: a, stop: null }], 2: [{ coin: b, stop: null }] }, { 3: [a] });
    const account = advance(emptyAccount(DAY0 - 1), rules, marketOf(BTC, [a, b]), DAY0 + 5, { slots: 2, costPct: 0, allowed: (day) => day < DAY0 + 2 });
    equal(account.trades.map((t) => t.symbol), ["A"]);
    equal(account.positions.length, 0);
  });

  it("refuses to go on without the candles of a held coin", () => {
    const coin = coinOf("A", flat(6));
    const rules = script({ 0: [{ coin, stop: null }] });
    const held = advance(emptyAccount(DAY0 - 1), rules, marketOf(BTC, [coin]), DAY0 + 2, free);
    throwsMatching(() => advance(held, rules, marketOf(BTC, []), DAY0 + 3, free), /no candles for A/);
  });

  it("gives the same record day by day, saved in between, as in one go", () => {
    const n = 420;
    const coins = [11, 23, 37, 41, 59, 61].map((seed) => coinOf(`C${seed}`, wander(n, seed, 0.002), (i) => ({ volume: 100 + ((i * seed) % 97) * 3 })));
    const market: Market = marketOf(coinOf("BTC", wander(n, 7, 0.001)), coins);
    for (const def of STRATEGIES) {
      const options = { slots: def.group === "bitcoin" ? 1 : 3, costPct: 0.3 };
      const rules = def.build(standardSettings(def), market);
      const whole = advance(emptyAccount(DAY0 + 200), rules, market, DAY0 + n - 1, options);
      let daily = emptyAccount(DAY0 + 200);
      for (let day = DAY0 + 201; day < DAY0 + n; day++) daily = JSON.parse(JSON.stringify(advance(daily, rules, market, day, options))) as typeof daily;
      equal(daily, JSON.parse(JSON.stringify(whole)) as typeof daily, def.id);
    }
  });
});
