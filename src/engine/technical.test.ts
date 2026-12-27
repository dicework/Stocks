import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { DEFAULT_CONFIG } from "../config.ts";
import type { Bar } from "../core/indicators.ts";
import { closeTo, equal, greaterThan, inRange, isNull, notNull } from "../core/testing.ts";
import { analyzeAt, analyzeTechnical, indexAtOrBefore, prepareTechnical, requiredBars } from "./technical.ts";

const config = DEFAULT_CONFIG.technical;
const DAY = 86_400_000;
const T0 = Date.UTC(2024, 0, 2, 14, 30);

function walk(n: number, seed: number, drift: number): Bar[] {
  let s = seed;
  const next = (): number => {
    s = (1_664_525 * s + 1_013_904_223) % 4_294_967_296;
    return s / 4_294_967_296;
  };
  const bars: Bar[] = [];
  let price = 50;
  for (let i = 0; i < n; i++) {
    const open = price;
    price = Math.max(1, price * (1 + drift + (next() - 0.5) * 0.03));
    bars.push({
      time: T0 + i * DAY,
      open,
      high: Math.max(open, price) * (1 + next() * 0.01),
      low: Math.min(open, price) * (1 - next() * 0.01),
      close: price,
      volume: Math.round(1_000_000 + next() * 2_000_000),
    });
  }
  return bars;
}

/** Deep equality with a numeric tolerance, so float noise cannot hide a real mismatch. */
function assertSame(a: unknown, b: unknown, path = "result"): void {
  if (typeof a === "number" && typeof b === "number") {
    closeTo(a, b, 9, `${path}: ${a} vs ${b}`);
    return;
  }
  if (Array.isArray(a) && Array.isArray(b)) {
    equal(a.length, b.length, `${path}: length`);
    a.forEach((v, i) => assertSame(v, b[i], `${path}[${i}]`));
    return;
  }
  if (a !== null && b !== null && typeof a === "object" && typeof b === "object") {
    const keys = Object.keys(a as object).sort();
    equal(keys, Object.keys(b as object).sort(), `${path}: keys`);
    for (const k of keys) {
      assertSame((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k], `${path}.${k}`);
    }
    return;
  }
  assert.strictEqual(a, b, path);
}

describe("prepared series", () => {
  const bars = walk(420, 17, 0.0012);
  const bench = walk(420, 99, 0.0005);
  const prepared = prepareTechnical(bars, config);

  it("give exactly the same analysis as recomputing on truncated history", () => {
    for (const asOf of [requiredBars(config) - 1, 250, 301, 333, 380, 419]) {
      const fromTruncated = analyzeTechnical("TEST", bars, bench, config, asOf);
      const fromPrepared = analyzeAt("TEST", bars, prepared, bench, config, asOf);
      assertSame(fromPrepared, fromTruncated, `asOf=${asOf}`);
    }
  });

  it("reject series prepared for different bars", () => {
    assert.throws(() => analyzeAt("TEST", bars.slice(0, 300), prepared, bench, config, 299), /prepared for/);
  });
});

describe("analyzeTechnical", () => {
  it("refuses to score on warm-up history", () => {
    isNull(analyzeTechnical("TEST", walk(requiredBars(config) - 1, 3, 0.001), null, config));
    notNull(analyzeTechnical("TEST", walk(requiredBars(config), 3, 0.001), null, config));
  });

  it("keeps the score inside 0-100 and equal to the sum of contributions", () => {
    for (const seed of [1, 2, 3, 4, 5, 6, 7, 8]) {
      const result = notNull(analyzeTechnical("TEST", walk(320, seed, (seed - 4) * 0.001), null, config));
      inRange(result.score, 0, 100);
      closeTo(
        result.factors.reduce((acc, f) => acc + f.contribution, 0),
        result.score,
        10,
      );
      closeTo(
        result.factors.reduce((acc, f) => acc + f.weight, 0),
        1,
        12,
      );
      for (const f of result.factors) inRange(f.score, 0, 1);
    }
  });

  it("scores a steady uptrend's trend factor above a downtrend's", () => {
    const up = notNull(analyzeTechnical("UP", walk(320, 11, 0.003), null, config));
    const down = notNull(analyzeTechnical("DOWN", walk(320, 11, -0.003), null, config));
    const trend = (r: typeof up): number => r.factors.find((f) => f.name === "trend")?.score ?? -1;
    greaterThan(trend(up) - trend(down), 0.3);
    equal(down.setup.type, "none");
  });
});

describe("relative strength", () => {
  it("aligns the benchmark by timestamp, not by index", () => {
    // Stock doubles over the lookback; the benchmark is flat but is missing a day in
    // the middle. Index alignment would read the wrong benchmark bars.
    const lookback = config.momentumLookback;
    const n = 320;
    const stock: Bar[] = [];
    for (let i = 0; i < n; i++) {
      const close = i < n - 1 - lookback ? 100 : 100 + (100 * (i - (n - 1 - lookback))) / lookback;
      stock.push({ time: T0 + i * DAY, open: close, high: close * 1.001, low: close * 0.999, close, volume: 1_000_000 });
    }
    const bench: Bar[] = stock
      .filter((_, i) => i !== n - 30)
      .map((b) => ({ ...b, open: 400, high: 400.4, low: 399.6, close: 400 }));
    const result = notNull(analyzeTechnical("TEST", stock, bench, config));
    closeTo(result.snapshot.returnPct, 100, 9);
    closeTo(result.snapshot.relativeStrengthPct, 100, 9);
  });
});

describe("indexAtOrBefore", () => {
  const bars = [0, 10, 20, 30].map((t) => ({ time: t, open: 1, high: 1, low: 1, close: 1, volume: 1 }));

  it("finds exact and in-between timestamps", () => {
    equal(indexAtOrBefore(bars, 20), 2);
    equal(indexAtOrBefore(bars, 25), 2);
    equal(indexAtOrBefore(bars, 1_000), 3);
  });

  it("returns -1 before the first bar", () => {
    equal(indexAtOrBefore(bars, -1), -1);
  });
});
