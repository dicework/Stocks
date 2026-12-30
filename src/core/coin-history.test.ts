import { describe, it } from "node:test";

import { closedBars, type CoinBar, CoinHistory, DAY_MS, dayNumber, lastClosedDay } from "./coin-history.ts";
import { closeTo, equal, isNull, throwsMatching } from "./testing.ts";

const START = Date.UTC(2026, 0, 1);

export function bar(day: number, close: number, extra: Partial<CoinBar> = {}): CoinBar {
  return { time: START + day * DAY_MS, open: close, high: close, low: close, close, volume: 10, dollars: close * 10, ...extra };
}

describe("UTC days", () => {
  it("counts a day as closed only once UTC midnight has passed", () => {
    const midnight = Date.UTC(2026, 11, 30);
    equal(lastClosedDay(midnight - 1), dayNumber(Date.UTC(2026, 11, 28)));
    equal(lastClosedDay(midnight), dayNumber(Date.UTC(2026, 11, 29)));
  });

  it("drops the running day's candle at every hour, New York hours or not", () => {
    const bars = [bar(0, 1), bar(1, 2)];
    for (const hour of [0, 1, 12, 21, 23]) equal(closedBars(bars, START + DAY_MS + hour * 3_600_000).length, 1);
    equal(closedBars(bars, START + 2 * DAY_MS).length, 2);
  });
});

describe("CoinHistory", () => {
  it("finds a day's candle and says when there is none", () => {
    const coin = new CoinHistory("X", [bar(0, 1), bar(1, 2), bar(4, 3)]);
    const first = dayNumber(START);
    equal([first - 1, first, first + 1, first + 2, first + 4, first + 5].map((d) => coin.at(d)), [-1, 0, 1, -1, 2, -1]);
  });

  it("refuses candles that are out of order", () => {
    throwsMatching(() => new CoinHistory("X", [bar(1, 1), bar(0, 1)]), /out of order/);
  });

  it("leaves the current candle out of the previous high and low", () => {
    const coin = new CoinHistory("X", [bar(0, 5, { high: 6, low: 4 }), bar(1, 5, { high: 7, low: 3 }), bar(2, 50, { high: 99, low: 1 })]);
    equal(coin.priorHigh(2), [null, null, 7]);
    equal(coin.priorLow(2), [null, null, 3]);
  });

  it("compares a day's volume with the days before it only", () => {
    const coin = new CoinHistory("X", [bar(0, 1, { volume: 10 }), bar(1, 1, { volume: 20 }), bar(2, 1, { volume: 45 })]);
    const ratio = coin.volumeRatio(2);
    isNull(ratio[1]);
    closeTo(ratio[2], 3);
  });

  it("ranks today's band width among the days before", () => {
    const closes = Array.from({ length: 40 }, (_, i) => 100 + (i % 2 === 0 ? 1 : -1) * (40 - i));
    const coin = new CoinHistory("X", closes.map((c, i) => bar(i, c)));
    const rank = coin.bandWidthRank(5, 2, 20);
    isNull(rank[23]);
    // The swings shrink every day, so the newest band is narrower than all before it.
    equal(rank[39], 0);
  });

  it("prices a coin in another one and skips days the other did not trade", () => {
    const coin = new CoinHistory("A", [bar(0, 10), bar(1, 20), bar(2, 30), bar(3, 80)]);
    const other = new CoinHistory("B", [bar(0, 10), bar(1, 10), bar(3, 20)]);
    const series = coin.emaIn(other, 2);
    isNull(series[0]);
    closeTo(series[1], 1.5);
    isNull(series[2]);
    closeTo(series[3], 4 * (2 / 3) + 1.5 * (1 / 3));
  });

  it("never lets a later candle change an earlier value", () => {
    const closes = Array.from({ length: 160 }, (_, i) => 100 + 20 * Math.sin(i / 7) + (i % 5));
    const bars = closes.map((c, i) => bar(i, c, { high: c + 1, low: c - 1, volume: 10 + (i % 9) }));
    const all = new CoinHistory("X", bars);
    const cut = new CoinHistory("X", bars.slice(0, 130));
    const read = (c: CoinHistory): unknown[] =>
      [c.ema(20), c.sma(50), c.rsi(14), c.priorHigh(20), c.priorLow(20), c.volumeRatio(20), c.volumeTrend(), c.change(30), c.bandUpper(20, 2), c.bandWidthRank(20, 2, 100)].map((s) => s.slice(0, 130));
    equal(read(all), read(cut));
  });
});
