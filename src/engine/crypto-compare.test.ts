import { describe, it } from "node:test";

import { type CoinHistory } from "../core/coin-history.ts";
import { closeTo, equal, notNull } from "../core/testing.ts";
import { compareCoins, type PairOptions } from "./crypto-compare.ts";
import { coinOf, DAY0, flat, steps, wander } from "./crypto-testing.ts";

const free: PairOptions = { firstCostPct: 0, secondCostPct: 0, unusualPct: 20 };
const compare = (a: CoinHistory, b: CoinHistory, day: number, options = free) => notNull(compareCoins(a, b, day, options));

describe("Two coins against each other", () => {
  it("counts how many of the second coin one of the first buys", () => {
    // The owner's example: a coin that bought 55 yesterday buys 63 today.
    const p = compare(coinOf("BTC", [5500, 6300]), coinOf("SOL", [100, 100]), DAY0 + 1);
    equal(p.points, [{ day: DAY0, ratio: 55 }, { day: DAY0 + 1, ratio: 63 }]);
    equal(p.ratio, 63);
    equal(p.changes.map((c) => [c.days, c.day, c.ratio]), [[1, DAY0, 55]]);
  });

  it("gives each coin's own change, and what switching there and back would have left", () => {
    // BTC +10%, SOL +32%: the second did 1.2 times as well.
    const p = compare(coinOf("BTC", [100, 110]), coinOf("SOL", [10, 13.2]), DAY0 + 1);
    const c = notNull(p.changes[0]);
    closeTo(c.firstPct, 10, 10);
    closeTo(c.secondPct, 32, 10);
    closeTo(c.back, 1.2, 10);
  });

  it("charges both costs on both switches", () => {
    const p = compare(coinOf("BTC", [100, 100]), coinOf("SOL", [10, 10]), DAY0 + 1, { ...free, firstCostPct: 1, secondCostPct: 2 });
    // 100 of BTC: sell 99, buy 97.02 of SOL, sell 95.0796, buy 94.128804 of BTC.
    closeTo(notNull(p.changes[0]).back, 0.94128804, 12);
  });

  it("reads no close after the day asked for", () => {
    const [a, b] = [wander(200, 3), wander(200, 7)];
    const early = compare(coinOf("A", a), coinOf("B", b), DAY0 + 149);
    equal(early, compare(coinOf("A", a.slice(0, 150)), coinOf("B", b.slice(0, 150)), DAY0 + 149));
    equal(early.points.at(-1)?.day, DAY0 + 149);
  });

  it("uses only days both coins traded, and gives no answer without today's close of both", () => {
    const whole = coinOf("A", flat(10));
    const late = coinOf("B", flat(6, 50), undefined, 4);
    const p = compare(whole, late, DAY0 + 9);
    equal([p.points.length, p.points[0]?.day], [6, DAY0 + 4]);
    // Seven days ago only one of them traded, so that row is missing, not guessed.
    equal(p.changes.map((c) => c.days), [1]);
    equal(compareCoins(whole, coinOf("B", flat(9)), DAY0 + 9, free), null);
    equal(compareCoins(coinOf("A", flat(9)), whole, DAY0 + 9, free), null);
  });
});

describe("Whether today is unusual", () => {
  const day = DAY0 + 399;
  const one = coinOf("B", flat(400, 1));

  it("places the last close among the days before it", () => {
    const p = compare(coinOf("A", [...steps(399, 1, 1), 300.5]), one, day);
    equal(p.periods.map((x) => [x.key, x.from]), [[90, day - 90], [365, day - 365], ["all", DAY0]]);
    // Of the values 1 to 399 before it, 300 are lower.
    closeTo(p.periods[2]?.abovePct, (300 / 399) * 100, 10);
    equal(p.periods[2]?.low, { day: DAY0, ratio: 1 });
    equal(p.periods[2]?.high, { day: DAY0 + 398, ratio: 399 });
    // The last 90 days before it run from 310 to 399: all higher.
    equal([p.periods[0]?.abovePct, p.periods[0]?.level], [0, "few"]);
  });

  it("calls it unusual only among the highest or lowest days", () => {
    const level = (last: number) => compare(coinOf("A", [...steps(100, 1, 1), last]), coinOf("B", flat(101, 1)), DAY0 + 100).periods.at(-1)?.level;
    equal([level(80.5), level(79.5), level(20.5), level(21.5)], ["many", "normal", "few", "normal"]);
    // A price that never moves is not unusual in either direction.
    equal(compare(coinOf("A", flat(400, 5)), one, day).periods.map((x) => x.level), ["normal", "normal", "normal"]);
  });

  it("says the same with the two coins swapped", () => {
    const [a, b] = [coinOf("A", wander(400, 11)), coinOf("B", wander(400, 5))];
    const [there, back] = [compare(a, b, day), compare(b, a, day)];
    const mirror = { many: "few", few: "many", normal: "normal" } as const;
    there.periods.forEach((p, i) => {
      const q = notNull(back.periods[i]);
      closeTo(p.usual * q.usual, 1, 10);
      closeTo(p.abovePct + q.abovePct, 100, 10);
      closeTo(p.high.ratio * q.low.ratio, 1, 10);
      equal(q.level, mirror[p.level]);
    });
  });

  it("does not offer a period longer than the shared history", () => {
    const keys = (n: number) => compare(coinOf("A", wander(n, 2)), coinOf("B", wander(n, 9)), DAY0 + n - 1).periods.map((p) => p.key);
    equal([keys(30), keys(31), keys(90), keys(91), keys(120), keys(366), keys(367)], [[], ["all"], ["all"], [90], [90, "all"], [90, 365], [90, 365, "all"]]);
  });
});
