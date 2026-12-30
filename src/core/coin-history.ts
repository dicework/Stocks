/**
 * One coin's daily candles with the indicators the crypto strategies read.
 *
 * Crypto never closes, so a day here is a UTC day and is known by its number (days
 * since 1970). Indicators follow the contract of indicators.ts: same length as the
 * candles, `null` while warming up, and nothing reads a later candle. They are worked
 * out once and kept, because the past-results test asks for them thousands of times.
 */

import { bollinger, type Bar, ema, rollingMax, rollingMin, rsi, type Series, sma } from "./indicators.ts";

export const DAY_MS = 86_400_000;

export interface CoinBar extends Bar {
  /** Traded value of the day in dollars; `volume` is in coins. */
  dollars: number;
}

export const dayNumber = (ms: number): number => Math.floor(ms / DAY_MS);
export const dayText = (day: number): string => new Date(day * DAY_MS).toISOString().slice(0, 10);

/** The newest UTC day that is over at `nowMs`. The stock rule for this uses New York hours and is wrong here. */
export const lastClosedDay = (nowMs: number): number => dayNumber(nowMs) - 1;

/** Candles of finished UTC days only: the running day's candle still changes. */
export function closedBars(bars: readonly CoinBar[], nowMs: number): CoinBar[] {
  const last = lastClosedDay(nowMs);
  return bars.filter((b) => dayNumber(b.time) <= last);
}

/** Moves a series one candle later, so each value describes the candles before the current one. */
function previous(series: Series): Series {
  return series.map((_, i) => (i === 0 ? null : (series[i - 1] ?? null)));
}

export class CoinHistory {
  readonly symbol: string;
  readonly bars: readonly CoinBar[];
  readonly closes: readonly number[];
  readonly firstDay: number;
  readonly lastDay: number;
  /** Candle position for each day from firstDay on; -1 on a day without trading. */
  readonly #position: Int32Array;
  readonly #kept = new Map<string, Series>();
  /** Averages against another coin, kept per history: the same symbol can come with other candles. */
  readonly #against = new WeakMap<CoinHistory, Map<number, Series>>();
  readonly #days: number[];

  constructor(symbol: string, bars: readonly CoinBar[]) {
    if (bars.length === 0) throw new Error(`${symbol}: no candles`);
    this.symbol = symbol;
    this.bars = bars;
    this.closes = bars.map((b) => b.close);
    this.#days = bars.map((b) => dayNumber(b.time));
    this.firstDay = this.#days[0] as number;
    this.lastDay = this.#days[this.#days.length - 1] as number;
    this.#position = new Int32Array(this.lastDay - this.firstDay + 1).fill(-1);
    for (let i = 0; i < this.#days.length; i++) {
      const day = this.#days[i] as number;
      if (i > 0 && day <= (this.#days[i - 1] as number)) throw new Error(`${symbol}: candles are out of order at ${dayText(day)}`);
      this.#position[day - this.firstDay] = i;
    }
  }

  /** Position of the day's candle, or -1 when there is none. */
  at(day: number): number {
    return day < this.firstDay || day > this.lastDay ? -1 : (this.#position[day - this.firstDay] as number);
  }

  dayAt(index: number): number {
    return this.#days[index] as number;
  }

  #once(key: string, make: () => Series): Series {
    let series = this.#kept.get(key);
    if (series === undefined) {
      series = make();
      this.#kept.set(key, series);
    }
    return series;
  }

  ema(period: number): Series {
    return this.#once(`ema${period}`, () => ema(this.closes, period));
  }

  sma(period: number): Series {
    return this.#once(`sma${period}`, () => sma(this.closes, period));
  }

  rsi(period: number): Series {
    return this.#once(`rsi${period}`, () => rsi(this.closes, period));
  }

  /** Highest price of the `period` candles before the current one, which is not part of it. */
  priorHigh(period: number): Series {
    return this.#once(`high${period}`, () => previous(rollingMax(this.bars.map((b) => b.high), period)));
  }

  /** Lowest price of the `period` candles before the current one. */
  priorLow(period: number): Series {
    return this.#once(`low${period}`, () => previous(rollingMin(this.bars.map((b) => b.low), period)));
  }

  /** The day's volume divided by the average of the `period` days before it. */
  volumeRatio(period: number): Series {
    return this.#once(`volume${period}`, () => {
      const average = previous(sma(this.bars.map((b) => b.volume), period));
      return this.bars.map((b, i) => {
        const a = average[i] ?? null;
        return a === null || a <= 0 ? null : b.volume / a;
      });
    });
  }

  /** Average volume of the last 7 days divided by that of the last 30: above 1, interest is growing. */
  volumeTrend(): Series {
    return this.#once("volumeTrend", () => {
      const volumes = this.bars.map((b) => b.volume);
      const week = sma(volumes, 7);
      const month = sma(volumes, 30);
      return volumes.map((_, i) => {
        const w = week[i] ?? null;
        const m = month[i] ?? null;
        return w === null || m === null || m <= 0 ? null : w / m;
      });
    });
  }

  /** Average dollars traded per day over the last 20. */
  averageDollars(): Series {
    return this.#once("dollars", () => sma(this.bars.map((b) => b.dollars), 20));
  }

  /** Price change over `days` candles, as a fraction. */
  change(days: number): Series {
    return this.#once(`change${days}`, () => this.closes.map((c, i) => (i < days ? null : c / (this.closes[i - days] as number) - 1)));
  }

  bandUpper(period: number, width: number): Series {
    return this.#once(`upper${period}/${width}`, () => bollinger(this.closes, period, width).upper);
  }

  bandMiddle(period: number): Series {
    return this.sma(period);
  }

  /**
   * How narrow the Bollinger Bands are against the `lookback` days before: the percentile
   * (0-100) of today's band width among theirs. Low means the coin has been quiet.
   */
  bandWidthRank(period: number, width: number, lookback: number): Series {
    return this.#once(`rank${period}/${width}/${lookback}`, () => {
      const widths = bollinger(this.closes, period, width).bandwidth;
      return widths.map((w, i) => {
        if (w === null || i < lookback || (widths[i - lookback] ?? null) === null) return null;
        let below = 0;
        for (let j = i - lookback; j < i; j++) if ((widths[j] as number) < w) below++;
        return (below / lookback) * 100;
      });
    });
  }

  /** This coin's EMA when it is priced in `other` (ALT/BTC); days the other did not trade are skipped as unknown. */
  emaIn(other: CoinHistory, period: number): Series {
    let kept = this.#against.get(other);
    if (kept === undefined) this.#against.set(other, (kept = new Map()));
    let out = kept.get(period);
    if (out === undefined) {
      const ratios: number[] = [];
      const places: number[] = [];
      for (let i = 0; i < this.closes.length; i++) {
        const j = other.at(this.dayAt(i));
        if (j < 0) continue;
        ratios.push((this.closes[i] as number) / (other.closes[j] as number));
        places.push(i);
      }
      out = new Array<number | null>(this.closes.length).fill(null);
      ema(ratios, period).forEach((value, k) => {
        (out as Series)[places[k] as number] = value;
      });
      kept.set(period, out);
    }
    return out;
  }
}
