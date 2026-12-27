import { describe, it } from "node:test";

import {
  adx,
  atr,
  averageDollarVolume,
  type Bar,
  bollinger,
  ema,
  macd,
  nearestLevels,
  percentFromHigh,
  pivotHighs,
  realizedVolatility,
  relativeVolume,
  rma,
  roc,
  rollingMax,
  rsi,
  type Series,
  slopePercent,
  sma,
  trueRange,
} from "./indicators.ts";
import {
  closeTo,
  equal,
  greaterThan,
  inRange,
  isNull,
  lessThan,
  throwsMatching,
} from "./testing.ts";

// --------------------------------------------------------------------------
// Fixtures
// --------------------------------------------------------------------------

function bar(close: number, opts: Partial<Bar> = {}): Bar {
  return {
    time: 0,
    open: opts.open ?? close,
    high: opts.high ?? close,
    low: opts.low ?? close,
    close,
    volume: opts.volume ?? 1_000,
  };
}

/** Deterministic pseudo-random walk, so tests are reproducible without fixtures. */
function randomWalk(n: number, seed = 42): Bar[] {
  let s = seed;
  const next = (): number => {
    // Numerical Recipes LCG; adequate for generating test data.
    s = (1_664_525 * s + 1_013_904_223) % 4_294_967_296;
    return s / 4_294_967_296;
  };
  const bars: Bar[] = [];
  let price = 100;
  for (let i = 0; i < n; i++) {
    const open = price;
    price = Math.max(1, price + (next() - 0.48) * 2);
    bars.push({
      time: Date.UTC(2024, 0, 1) + i * 86_400_000,
      open,
      high: Math.max(open, price) + next() * 0.8,
      low: Math.min(open, price) - next() * 0.8,
      close: price,
      volume: Math.round(500_000 + next() * 1_500_000),
    });
  }
  return bars;
}

function closesOf(bars: readonly Bar[]): number[] {
  return bars.map((b) => b.close);
}

function firstDefinedIndex(s: Series): number {
  return s.findIndex((v) => v !== null);
}

// --------------------------------------------------------------------------
// The alignment contract
// --------------------------------------------------------------------------

describe("output alignment", () => {
  const bars = randomWalk(300);
  const closes = closesOf(bars);

  const cases: Array<[string, Series, number]> = [
    ["sma(20)", sma(closes, 20), 19],
    ["ema(20)", ema(closes, 20), 19],
    ["rma(14)", rma(closes, 14), 13],
    ["rsi(14)", rsi(closes, 14), 14],
    ["atr(14)", atr(bars, 14), 13],
    ["roc(10)", roc(closes, 10), 10],
    ["bollinger(20).middle", bollinger(closes, 20).middle, 19],
    ["relativeVolume(20)", relativeVolume(bars, 20), 20],
    ["averageDollarVolume(20)", averageDollarVolume(bars, 20), 19],
    ["rollingMax(50)", rollingMax(closes, 50), 49],
    ["realizedVolatility(20)", realizedVolatility(closes, 20), 20],
    ["macd().macd", macd(closes).macd, 25],
    ["macd().signal", macd(closes).signal, 33],
  ];

  for (const [name, series, expected] of cases) {
    it(`${name} keeps input length`, () => {
      equal(series.length, closes.length);
    });
    it(`${name} becomes defined at index ${expected}`, () => {
      equal(firstDefinedIndex(series), expected);
    });
  }

  it("adx(14) is defined only after both smoothing stages have filled", () => {
    const result = adx(bars, 14);
    equal(result.plusDI.length, bars.length);
    // +DI needs `period` directional-movement values, which start at bar 1.
    equal(firstDefinedIndex(result.plusDI), 14);
    // ADX smooths DX over another `period` bars on top of that.
    equal(firstDefinedIndex(result.adx), 27);
  });
});

/**
 * The most important property in the whole codebase: an indicator's value at bar i
 * must not change when later bars arrive. Anything that fails this is look-ahead
 * bias, and a backtest built on it is worthless.
 */
describe("no look-ahead", () => {
  const bars = randomWalk(260);
  const closes = closesOf(bars);
  const cut = 200;

  function assertStable(name: string, full: Series, truncated: Series): void {
    for (let i = 0; i <= cut; i++) {
      const a = truncated[i] ?? null;
      const b = full[i] ?? null;
      if (a === null || b === null) {
        equal(a, b, `${name} null-ness differs at index ${i}`);
        continue;
      }
      closeTo(a, b, 10, `${name} differs at index ${i}: ${a} vs ${b}`);
    }
  }

  const fromCloses: Array<[string, (c: number[]) => Series]> = [
    ["sma(50)", (c) => sma(c, 50)],
    ["ema(21)", (c) => ema(c, 21)],
    ["rma(14)", (c) => rma(c, 14)],
    ["rsi(14)", (c) => rsi(c, 14)],
    ["roc(20)", (c) => roc(c, 20)],
    ["macd().macd", (c) => macd(c).macd],
    ["macd().signal", (c) => macd(c).signal],
    ["macd().histogram", (c) => macd(c).histogram],
    ["bollinger().upper", (c) => bollinger(c, 20).upper],
    ["bollinger().percentB", (c) => bollinger(c, 20).percentB],
    ["realizedVolatility(20)", (c) => realizedVolatility(c, 20)],
    ["rollingMax(60)", (c) => rollingMax(c, 60)],
  ];

  for (const [name, fn] of fromCloses) {
    it(`${name} is unchanged by future bars`, () => {
      assertStable(name, fn(closes), fn(closes.slice(0, cut + 1)));
    });
  }

  const fromBars: Array<[string, (b: Bar[]) => Series]> = [
    ["atr(14)", (b) => atr(b, 14)],
    ["adx(14).adx", (b) => adx(b, 14).adx],
    ["adx(14).plusDI", (b) => adx(b, 14).plusDI],
    ["relativeVolume(20)", (b) => relativeVolume(b, 20)],
    ["averageDollarVolume(20)", (b) => averageDollarVolume(b, 20)],
    ["percentFromHigh(252)", (b) => percentFromHigh(b, 252)],
  ];

  for (const [name, fn] of fromBars) {
    it(`${name} is unchanged by future bars`, () => {
      assertStable(name, fn(bars), fn(bars.slice(0, cut + 1)));
    });
  }

  it("detects a difference when one genuinely exists", () => {
    // Guards the assertion helper itself: two different lookbacks must disagree,
    // otherwise the stability tests above could be passing vacuously.
    const short = percentFromHigh(bars, 20);
    const long = percentFromHigh(bars, 252);
    let differs = false;
    for (let i = 252; i < bars.length; i++) {
      if (Math.abs((short[i] as number) - (long[i] as number)) > 1e-9) differs = true;
    }
    equal(differs, true);
  });
});

// --------------------------------------------------------------------------
// Moving averages
// --------------------------------------------------------------------------

describe("sma", () => {
  it("averages the window", () => {
    equal(sma([1, 2, 3, 4, 5], 3), [null, null, 2, 3, 4]);
  });

  it("is exact on a linear ramp", () => {
    const values = Array.from({ length: 100 }, (_, i) => i + 1);
    const out = sma(values, 10);
    // The mean of the 10 integers ending at i+1 is (i+1) - 4.5.
    for (let i = 9; i < values.length; i++) closeTo(out[i], i + 1 - 4.5, 12);
  });

  it("rejects a non-positive period", () => {
    throwsMatching(() => sma([1, 2, 3], 0), /positive integer/);
  });
});

describe("ema", () => {
  it("follows the recursion from an SMA seed", () => {
    const out = ema([1, 2, 3, 4, 5, 6], 3);
    const alpha = 2 / 4;
    const e3 = alpha * 4 + (1 - alpha) * 2;
    const e4 = alpha * 5 + (1 - alpha) * e3;
    const e5 = alpha * 6 + (1 - alpha) * e4;
    closeTo(out[2], 2, 12);
    closeTo(out[3], e3, 12);
    closeTo(out[4], e4, 12);
    closeTo(out[5], e5, 12);
  });

  it("is a fixed point on a constant series", () => {
    const out = ema(new Array(50).fill(7), 10);
    for (let i = 9; i < 50; i++) closeTo(out[i], 7, 12);
  });
});

describe("rma", () => {
  it("applies Wilder's 1/period smoothing", () => {
    const out = rma([1, 2, 3, 4, 5], 3);
    const r3 = (2 * 2 + 4) / 3;
    const r4 = (r3 * 2 + 5) / 3;
    closeTo(out[2], 2, 12);
    closeTo(out[3], r3, 12);
    closeTo(out[4], r4, 12);
  });

  it("converges to the level of a constant series", () => {
    closeTo(rma(new Array(60).fill(3.5), 14)[59], 3.5, 12);
  });
});

// --------------------------------------------------------------------------
// Momentum
// --------------------------------------------------------------------------

describe("rsi", () => {
  it("is 100 when every bar closes higher", () => {
    const out = rsi(
      Array.from({ length: 40 }, (_, i) => 100 + i),
      14,
    );
    closeTo(out[14], 100, 10);
    closeTo(out[39], 100, 10);
  });

  it("is 0 when every bar closes lower", () => {
    const out = rsi(
      Array.from({ length: 40 }, (_, i) => 200 - i),
      14,
    );
    closeTo(out[39], 0, 10);
  });

  it("is 50 on a flat series", () => {
    closeTo(rsi(new Array(40).fill(50), 14)[39], 50, 10);
  });

  it("matches an independent Wilder loop", () => {
    const closes = closesOf(randomWalk(120, 7));
    const period = 14;
    const out = rsi(closes, period);

    // Reference: the 100 - 100/(1 + RS) form, accumulated straight from the definition.
    let avgGain = 0;
    let avgLoss = 0;
    for (let i = 1; i <= period; i++) {
      const ch = (closes[i] as number) - (closes[i - 1] as number);
      avgGain += Math.max(ch, 0) / period;
      avgLoss += Math.max(-ch, 0) / period;
    }
    const expected: number[] = [100 - 100 / (1 + avgGain / avgLoss)];
    for (let i = period + 1; i < closes.length; i++) {
      const ch = (closes[i] as number) - (closes[i - 1] as number);
      avgGain = (avgGain * (period - 1) + Math.max(ch, 0)) / period;
      avgLoss = (avgLoss * (period - 1) + Math.max(-ch, 0)) / period;
      expected.push(100 - 100 / (1 + avgGain / avgLoss));
    }
    for (let k = 0; k < expected.length; k++) {
      closeTo(out[period + k], expected[k] as number, 9);
    }
  });

  it("stays within [0, 100]", () => {
    for (const v of rsi(closesOf(randomWalk(400, 11)), 14)) {
      if (v === null) continue;
      inRange(v, 0, 100);
    }
  });
});

describe("macd", () => {
  it("is zero on a constant series", () => {
    const { macd: line, signal, histogram } = macd(new Array(80).fill(42));
    closeTo(line[79], 0, 12);
    closeTo(signal[79], 0, 12);
    closeTo(histogram[79], 0, 12);
  });

  it("equals fast EMA minus slow EMA", () => {
    const closes = closesOf(randomWalk(150, 3));
    const line = macd(closes, 12, 26, 9).macd;
    const fast = ema(closes, 12);
    const slow = ema(closes, 26);
    for (let i = 25; i < closes.length; i++) {
      closeTo(line[i], (fast[i] as number) - (slow[i] as number), 12);
    }
  });

  it("histogram equals line minus signal", () => {
    const closes = closesOf(randomWalk(150, 5));
    const { macd: line, signal, histogram } = macd(closes);
    for (let i = 33; i < closes.length; i++) {
      closeTo(histogram[i], (line[i] as number) - (signal[i] as number), 12);
    }
  });

  it("rejects a fast period that is not shorter than the slow one", () => {
    throwsMatching(() => macd([1, 2, 3], 26, 12), /must be less than/);
  });
});

describe("roc", () => {
  it("measures percent change over the lookback", () => {
    const out = roc([100, 110, 121], 1);
    closeTo(out[1], 10, 12);
    closeTo(out[2], 10, 12);
  });
});

// --------------------------------------------------------------------------
// Volatility
// --------------------------------------------------------------------------

describe("trueRange", () => {
  it("uses high - low for the first bar", () => {
    closeTo(trueRange([bar(10, { high: 12, low: 9 })])[0], 3, 12);
  });

  it("accounts for gaps through the previous close", () => {
    const bars = [bar(10, { high: 11, low: 9 }), bar(20, { high: 21, low: 19 })];
    // Gap up: |high - prevClose| = 21 - 10 = 11 dominates the 2-point bar range.
    closeTo(trueRange(bars)[1], 11, 12);
  });
});

describe("atr", () => {
  it("equals the constant range when every bar has the same range and no gaps", () => {
    const bars = new Array(60).fill(null).map(() => bar(100, { high: 101, low: 99 }));
    closeTo(atr(bars, 14)[59], 2, 10);
  });

  it("is never negative", () => {
    for (const v of atr(randomWalk(200, 9), 14)) {
      if (v === null) continue;
      greaterThan(v, -1e-12);
    }
  });
});

describe("bollinger", () => {
  it("collapses to the mean on a constant series", () => {
    const { middle, upper, lower, percentB, bandwidth } = bollinger(new Array(40).fill(20), 20, 2);
    closeTo(middle[39], 20, 12);
    closeTo(upper[39], 20, 12);
    closeTo(lower[39], 20, 12);
    closeTo(percentB[39], 0.5, 12);
    closeTo(bandwidth[39], 0, 12);
  });

  it("uses the population standard deviation", () => {
    // Mean 5, population sd exactly 2; the sample sd would be about 2.138.
    const { middle, upper } = bollinger([2, 4, 4, 4, 5, 5, 7, 9], 8, 1);
    closeTo(middle[7], 5, 12);
    closeTo(upper[7], 7, 12);
  });

  it("places percentB at 1 on the upper band and 0 on the lower", () => {
    const closes = closesOf(randomWalk(120, 13));
    const { upper, lower, percentB } = bollinger(closes, 20, 2);
    for (let i = 19; i < closes.length; i++) {
      const u = upper[i] as number;
      const l = lower[i] as number;
      closeTo(percentB[i], ((closes[i] as number) - l) / (u - l), 12);
    }
  });
});

describe("realizedVolatility", () => {
  it("is zero on a constant series", () => {
    closeTo(realizedVolatility(new Array(40).fill(10), 20)[39], 0, 12);
  });

  it("scales with the square root of time", () => {
    const closes: number[] = [100];
    for (let i = 1; i < 60; i++) {
      closes.push((closes[i - 1] as number) * Math.exp(i % 2 === 0 ? 0.01 : -0.01));
    }
    // 20 alternating log returns of +/-0.01: mean 0, sample sd = 0.01*sqrt(20/19).
    const expected = 0.01 * Math.sqrt(20 / 19) * Math.sqrt(252) * 100;
    closeTo(realizedVolatility(closes, 20, 252)[40], expected, 8);
  });
});

// --------------------------------------------------------------------------
// Trend strength
// --------------------------------------------------------------------------

describe("adx", () => {
  it("puts all directional movement on +DI in a clean uptrend", () => {
    const bars = Array.from({ length: 80 }, (_, i) =>
      bar(100 + i, { high: 100 + i + 0.5, low: 100 + i - 0.5 }),
    );
    const { plusDI, minusDI, adx: line } = adx(bars, 14);
    closeTo(minusDI[79], 0, 8);
    greaterThan(plusDI[79], 0);
    closeTo(line[79], 100, 6);
  });

  it("puts all directional movement on -DI in a clean downtrend", () => {
    const bars = Array.from({ length: 80 }, (_, i) =>
      bar(200 - i, { high: 200 - i + 0.5, low: 200 - i - 0.5 }),
    );
    const { plusDI, minusDI } = adx(bars, 14);
    closeTo(plusDI[79], 0, 8);
    greaterThan(minusDI[79], 0);
  });

  it("keeps DI and ADX values in [0, 100]", () => {
    const { plusDI, minusDI, adx: line } = adx(randomWalk(300, 21), 14);
    for (const series of [plusDI, minusDI, line]) {
      for (const v of series) {
        if (v === null) continue;
        inRange(v, 0, 100.000001);
      }
    }
  });
});

// --------------------------------------------------------------------------
// Volume
// --------------------------------------------------------------------------

describe("relativeVolume", () => {
  it("excludes the current bar from its own baseline", () => {
    const bars = new Array(20).fill(null).map(() => bar(100, { volume: 1_000 }));
    bars.push(bar(100, { volume: 3_000 }));
    // Baseline is the prior 20 bars at 1,000, so the spike reads a clean 3.0x.
    closeTo(relativeVolume(bars, 20)[20], 3, 12);
  });
});

describe("averageDollarVolume", () => {
  it("multiplies close by volume", () => {
    const bars = new Array(20).fill(null).map(() => bar(50, { volume: 10_000 }));
    closeTo(averageDollarVolume(bars, 20)[19], 500_000, 6);
  });
});

// --------------------------------------------------------------------------
// Structure
// --------------------------------------------------------------------------

describe("percentFromHigh", () => {
  it("is negative below the rolling high", () => {
    closeTo(percentFromHigh([bar(10), bar(20), bar(15)], 3)[2], -25, 12);
  });
});

describe("pivotHighs", () => {
  it("finds the peak and reports when it became knowable", () => {
    const bars = [1, 2, 3, 4, 5, 9, 5, 4, 3, 2, 1].map((c) => bar(c, { high: c, low: c }));
    const pivots = pivotHighs(bars, 3, 3);
    equal(pivots.length, 1);
    equal(pivots[0]?.index, 5);
    equal(pivots[0]?.price, 9);
    // Three bars must print after the peak before it is confirmed.
    equal(pivots[0]?.confirmedAt, 8);
  });

  it("ignores a peak that has not yet been confirmed", () => {
    const bars = [1, 2, 3, 4, 5, 9, 5].map((c) => bar(c, { high: c, low: c }));
    equal(pivotHighs(bars, 3, 3).length, 0);
  });
});

describe("nearestLevels", () => {
  it("only uses pivots confirmed at or before the reference bar", () => {
    // A peak of 130 at index 10 is not confirmed until index 13.
    const bars = [100, 102, 104, 106, 108, 110, 112, 114, 118, 124, 130, 124, 118, 114, 112].map(
      (c) => bar(c, { high: c, low: c }),
    );
    isNull(nearestLevels(bars, 12, { left: 3, right: 3 }).resistance);
    closeTo(nearestLevels(bars, 13, { left: 3, right: 3 }).resistance, 130, 12);
  });
});

describe("slopePercent", () => {
  it("is positive for a rising series and negative for a falling one", () => {
    const rising: Series = Array.from({ length: 30 }, (_, i) => 100 + i);
    const falling: Series = Array.from({ length: 30 }, (_, i) => 100 - i);
    greaterThan(slopePercent(rising, 29, 20), 0);
    lessThan(slopePercent(falling, 29, 20), 0);
  });

  it("is zero on a flat series", () => {
    closeTo(slopePercent(new Array(30).fill(50) as Series, 29, 20), 0, 12);
  });

  it("returns null when the window reaches into warm-up nulls", () => {
    isNull(slopePercent([null, null, 1, 2, 3], 4, 5));
  });
});
