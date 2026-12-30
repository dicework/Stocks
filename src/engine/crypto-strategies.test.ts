import { describe, it } from "node:test";

import type { CoinHistory } from "../core/coin-history.ts";
import { closeTo, equal, isNull, notNull, throwsMatching } from "../core/testing.ts";
import {
  averageState,
  bitcoinSwitch,
  channelState,
  crossState,
  everyCombination,
  isPickDay,
  momentumScores,
  percentiles,
  readSettings,
  settingsKey,
  STRATEGIES,
  standardSettings,
  strategyById,
  strongerThanBitcoin,
} from "./crypto-strategies.ts";
import { coinOf, DAY0, flat, marketOf, steps, wander } from "./crypto-testing.ts";

const NONE: ReadonlySet<CoinHistory> = new Set();
const flips = (state: boolean[]): number[] => state.flatMap((v, i) => (v !== (state[i - 1] ?? false) ? [i] : []));

describe("Bitcoin rules", () => {
  it("averages: in while the fast one is above the slow one", () => {
    const coin = coinOf("BTC", [...flat(10), ...steps(10, 110, 5), ...steps(15, 150, -10)]);
    const state = crossState(coin, 3, 6, null);
    const fast = coin.ema(3);
    const slow = coin.ema(6);
    state.forEach((v, i) => equal(v, fast[i] != null && slow[i] != null && (fast[i] as number) > (slow[i] as number)));
    equal(flips(state).length, 2);
  });

  it("averages with a floor: waits for the price, buys on a later day, and is not thrown out by the floor", () => {
    const coin = coinOf("BTC", [...flat(10), ...steps(10, 101, 1), ...flat(5, 111)]);
    // The price passes the floor only at 105, days after the averages crossed at 101.
    const state = crossState(coin, 3, 6, flat(25, 104.5));
    equal(flips(state), [14]);
    // The floor jumps above the price while the averages still say up: the position stays.
    const floor = [...flat(20, 0), ...flat(5, 999)];
    equal(crossState(coin, 3, 6, floor)[21], true);
  });

  it("long average: needs the asked number of closes in a row, both ways", () => {
    const closes = [100, 100, 100, 110, 90, 110, 112, 114, 90, 116, 80, 78, 76];
    const coin = coinOf("BTC", closes);
    const one = averageState(coin, 3, 1);
    const two = averageState(coin, 3, 2);
    // Day 3 closes above but day 4 falls back, so two in a row are first seen on day 6.
    equal(one[3], true);
    equal(two[3], false);
    equal(flips(two), [6, 11]);
  });

  it("breakout: compares with the days before, so a day cannot break its own high", () => {
    const coin = coinOf("BTC", [10, 11, 10, 11, 10, 12, 12, 11, 9], (i) => (i === 5 ? { high: 50 } : {}));
    const state = channelState(coin, 3, 2);
    // Closes at 12, above the 11 of the three days before, though the same day's high was 50.
    equal(state[5], true);
    equal(flips(state)[1], 7);
  });

  it("RSI: in above the level, out at it or below", () => {
    const bitcoin = coinOf("BTC", wander(120, 5));
    const def = strategyById("btc5");
    const rules = def.build(standardSettings(def), marketOf(bitcoin));
    const values = bitcoin.rsi(14);
    for (let i = 20; i < 120; i++) {
      equal(rules.entries(DAY0 + i, NONE).length === 1, (values[i] as number) > 50);
      equal(rules.exit(bitcoin, DAY0 + i, NONE) === null, (values[i] as number) > 50);
    }
  });

  it("the switch is strategy 1 with the 200-day average, whatever is chosen on the page", () => {
    const bitcoin = coinOf("BTC", [...flat(210), ...steps(30, 101, 2)]);
    const on = bitcoinSwitch(bitcoin);
    equal([on(DAY0 + 209), on(DAY0 + 239), on(DAY0 + 5000)], [false, true, false]);
  });
});

/** Every condition of a rule for one coin, as ✓ and ✗. */
const passes = (id: string, coin: CoinHistory, day: number, market: ReturnType<typeof marketOf>, change: Record<string, string> = {}): boolean[] => {
  const def = strategyById(id);
  return def.build({ ...standardSettings(def), ...change }, market).checks(coin, day).map((c) => c.ok);
};

describe("Altcoin rules", () => {
  const rising = coinOf("BTC", steps(300, 100, 1));
  const falling = coinOf("BTC", steps(300, 500, -1));

  it("2: breakout, double volume, trend and Bitcoin each decide", () => {
    const closes = [...flat(299), 110];
    const loud = (volume: number) => (i: number) => (i === 299 ? { volume, low: 99 } : {});
    const day = DAY0 + 299;
    equal(passes("alt2", coinOf("A", closes, loud(200)), day, marketOf(rising)), [true, true, true, true]);
    equal(passes("alt2", coinOf("A", closes, loud(199)), day, marketOf(rising)), [true, false, true, true]);
    equal(passes("alt2", coinOf("A", closes, loud(200)), day, marketOf(falling)), [true, true, true, false]);
    equal(passes("alt2", coinOf("A", [...flat(299), 100], loud(200)), day, marketOf(rising))[0], false);
    const coin = coinOf("A", closes, loud(200));
    const def = strategyById("alt2");
    const entry = notNull(def.build(standardSettings(def), marketOf(rising, [coin])).entries(day, NONE)[0]);
    equal(entry.stop, 99, "the stop is the breakout day's low");
  });

  it("3: buys only on the day of the crossing, not on later days of the same trend", () => {
    const closes = [...steps(150, 300, -1), ...steps(60, 151, 3)];
    const coin = coinOf("A", closes, (i) => ({ volume: 100 + i }));
    const market = marketOf(coinOf("BTC", flat(210)), [coin]);
    const def = strategyById("alt3");
    const rules = def.build(standardSettings(def), market);
    const days = closes.map((_, i) => i).filter((i) => rules.entries(DAY0 + i, NONE).length > 0);
    const fast = coin.ema(20);
    const slow = coin.ema(50);
    equal(days, closes.map((_, i) => i).filter((i) => i > 50 && (fast[i] as number) > (slow[i] as number) && (fast[i - 1] as number) <= (slow[i - 1] as number)));
    equal(days.length, 1);
  });

  it("4: a quiet coin that closes above its band is bought, a restless one is not", () => {
    const quiet = Array.from({ length: 200 }, (_, i) => 100 + (i % 2 === 0 ? 1 : -1) * (i < 170 ? 5 : 0.5));
    const day = DAY0 + 200;
    const loud = (i: number) => (i === 200 ? { volume: 150 } : {});
    const bitcoin = coinOf("BTC", flat(201));
    equal(passes("alt4", coinOf("A", [...quiet, 102], loud), day, marketOf(bitcoin)), [true, true, true, true]);
    const restless = Array.from({ length: 200 }, (_, i) => 100 + (i % 2 === 0 ? 1 : -1) * (i < 170 ? 0.5 : 5));
    equal(passes("alt4", coinOf("A", [...restless, 125], loud), day, marketOf(bitcoin))[0], false);
  });

  it("1: ranks by the lead over Bitcoin and buys only on the weekly pick day", () => {
    const n = 200;
    const pickDay = Array.from({ length: 7 }, (_, k) => DAY0 + n - 1 - k).find((d) => isPickDay(d, 7)) as number;
    const loud = (i: number) => ({ volume: DAY0 + i === pickDay ? 500 : 100 });
    const coins = [1, 2, 3, 4, 5, 6].map((k) => coinOf(`C${k}`, steps(n, 100, k), loud));
    const def = strategyById("alt1");
    const rules = def.build({ ...standardSettings(def), top: "5" }, marketOf(coinOf("BTC", steps(n, 100, 0.5)), coins));
    equal(rules.entries(pickDay, NONE).map((e) => e.coin.symbol), ["C6", "C5", "C4", "C3", "C2"]);
    equal(rules.entries(pickDay - 1, NONE), []);
    const lead = notNull(rules.checks(coins[0] as CoinHistory, pickDay).find((c) => c.label.startsWith("Among")));
    equal([lead.ok, lead.detail], [false, "place 6 of 6"]);
  });

  it("1: keeps a held coin until it leaves the top 20 or its average, not at the first slip", () => {
    const n = 200;
    const pickDay = Array.from({ length: 7 }, (_, k) => DAY0 + n - 1 - k).find((d) => isPickDay(d, 7)) as number;
    const coins = Array.from({ length: 25 }, (_, k) => coinOf(`C${k}`, steps(n, 100, 25 - k)));
    const rules = strategyById("alt1").build(standardSettings(strategyById("alt1")), marketOf(coinOf("BTC", flat(n)), coins));
    const held = new Set(coins);
    isNull(rules.exit(coins[19] as CoinHistory, pickDay, held));
    equal(rules.exit(coins[20] as CoinHistory, pickDay, held), "it dropped out of the top 20");
    isNull(rules.exit(coins[20] as CoinHistory, pickDay - 1, held), "between pick days only the average counts");
    const sinking = coinOf("S", [...steps(n - 10, 100, 1), ...flat(10, 50)]);
    equal(rules.exit(sinking, pickDay - 1, held), "it closed below its 50-day average");
  });

  it("5: the score is the weighted place among all coins", () => {
    const n = 120;
    const slow = coinOf("SLOW", steps(n, 100, 0.1));
    const mid = coinOf("MID", steps(n, 100, 1));
    const fast = coinOf("FAST", steps(n, 100, 3), (i) => ({ volume: i >= n - 7 ? 300 : 100 }));
    const scores = momentumScores([slow, fast, mid], coinOf("BTC", flat(n)), DAY0 + n - 1);
    const of = (c: CoinHistory): number => notNull(scores.find((s) => s.coin === c)).score;
    closeTo(of(fast), 100);
    // The two equal volumes share the places 0 and 50.
    closeTo(of(mid), 0.85 * 50 + 0.15 * 25);
    closeTo(of(slow), 0.15 * 25);
  });

  it("never buys what is not allowed or already held", () => {
    const coin = coinOf("A", [...flat(299), 110], (i) => (i === 299 ? { volume: 500 } : {}));
    const def = strategyById("alt2");
    const build = (eligible: () => boolean) => def.build(standardSettings(def), marketOf(rising, [coin], eligible));
    equal(build(() => true).entries(DAY0 + 299, NONE).length, 1);
    equal(build(() => false).entries(DAY0 + 299, NONE).length, 0);
    equal(build(() => true).entries(DAY0 + 299, new Set([coin])).length, 0);
  });

  it("a coin's trend against Bitcoin is not its trend in dollars", () => {
    const bitcoin = coinOf("BTC", steps(60, 100, 5));
    const slower = coinOf("A", steps(60, 100, 1));
    equal(strongerThanBitcoin(slower, bitcoin, DAY0 + 59), false);
    equal(strongerThanBitcoin(slower, coinOf("BTC", flat(60)), DAY0 + 59), true);
    isNull(strongerThanBitcoin(slower, bitcoin, DAY0 + 5));
  });
});

describe("Percentiles and settings", () => {
  it("gives equal values the same place", () => {
    equal(percentiles([3, 1, 2]), [100, 0, 50]);
    equal(percentiles([5, 5, 5]), [50, 50, 50]);
    equal(percentiles([7]), [0]);
  });

  it("offers every combination the strategies were written with", () => {
    equal(STRATEGIES.map((s) => everyCombination(s).length), [8, 3, 12, 9, 9, 36, 36, 3, 3, 144]);
    for (const def of STRATEGIES) {
      const keys = everyCombination(def).map((s) => settingsKey(def, s));
      equal(new Set(keys).size, keys.length);
      equal(keys.includes(settingsKey(def, standardSettings(def))), true);
    }
  });

  it("falls back to the standard value for anything that is not offered", () => {
    const def = strategyById("btc4");
    equal(readSettings(def, { enter: "20", leave: "7" }), { enter: "20", leave: "20" });
    equal(readSettings(def, "nonsense"), standardSettings(def));
    throwsMatching(() => strategyById("btc9"), /no crypto strategy/);
  });

  it("does not look ahead: a rule gives the same answer when the later candles do not exist yet", () => {
    const n = 420;
    const cut = 380;
    const build = (length: number) => {
      const shape = (seed: number) => (i: number) => ({ volume: 100 + ((i * seed) % 97) * 3 });
      const coins = [11, 23, 37, 41, 59].map((seed) => coinOf(`C${seed}`, wander(n, seed, 0.002).slice(0, length), shape(seed)));
      return marketOf(coinOf("BTC", wander(n, 7, 0.001).slice(0, length)), coins);
    };
    const all = build(n);
    const past = build(cut);
    for (const def of STRATEGIES) {
      const a = def.build(standardSettings(def), all);
      const b = def.build(standardSettings(def), past);
      for (let day = DAY0 + 210; day < DAY0 + cut; day++) {
        equal(a.entries(day, NONE).map((e) => [e.coin.symbol, e.stop]), b.entries(day, NONE).map((e) => [e.coin.symbol, e.stop]), `${def.id} entries`);
        const [ca, cb] = def.group === "bitcoin" ? [all.bitcoin, past.bitcoin] : [all.coins[0] as CoinHistory, past.coins[0] as CoinHistory];
        equal(a.exit(ca, day, NONE), b.exit(cb, day, NONE), `${def.id} exit`);
        equal(a.checks(ca, day), b.checks(cb, day), `${def.id} checks`);
      }
    }
  });
});
