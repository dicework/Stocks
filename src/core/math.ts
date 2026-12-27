/**
 * Statistical primitives.
 *
 * Two variance estimators are exposed on purpose and are NOT interchangeable:
 *   - ddof = 0 (population, divide by n)   -> Bollinger Bands, by convention.
 *   - ddof = 1 (sample, divide by n - 1)   -> return volatility, Sharpe, Sortino.
 * Using the wrong one silently biases risk metrics, so every caller states which.
 */

export function sum(xs: readonly number[]): number {
  let total = 0;
  for (const x of xs) total += x;
  return total;
}

export function mean(xs: readonly number[]): number {
  if (xs.length === 0) throw new Error("mean: empty input");
  return sum(xs) / xs.length;
}

/** Two-pass variance. `ddof` is the delta degrees of freedom (0 population, 1 sample). */
export function variance(xs: readonly number[], ddof: 0 | 1): number {
  const n = xs.length;
  if (n - ddof <= 0) throw new Error(`variance: need more than ${ddof} observations, got ${n}`);
  const m = mean(xs);
  let ss = 0;
  for (const x of xs) {
    const d = x - m;
    ss += d * d;
  }
  return ss / (n - ddof);
}

export function stdev(xs: readonly number[], ddof: 0 | 1): number {
  return Math.sqrt(variance(xs, ddof));
}

/**
 * Ordinary-least-squares slope of `ys` against x = 0, 1, ... n-1.
 * Returns the change in y per one step of x.
 *
 * Closed form with x = 0..n-1 lets us use the exact sums
 *   Sx = n(n-1)/2 and Sxx = (n-1)n(2n-1)/6
 * instead of accumulating them, which keeps this exact for any n.
 */
export function linregSlope(ys: readonly number[]): number {
  const n = ys.length;
  if (n < 2) throw new Error("linregSlope: need at least 2 points");
  const sx = (n * (n - 1)) / 2;
  const sxx = ((n - 1) * n * (2 * n - 1)) / 6;
  let sy = 0;
  let sxy = 0;
  for (let i = 0; i < n; i++) {
    const y = ys[i] as number;
    sy += y;
    sxy += i * y;
  }
  const denom = n * sxx - sx * sx;
  if (denom === 0) throw new Error("linregSlope: degenerate x values");
  return (n * sxy - sx * sy) / denom;
}

/** Natural log returns. Output length is prices.length - 1. Throws on non-positive prices. */
export function logReturns(prices: readonly number[]): number[] {
  const out: number[] = [];
  for (let i = 1; i < prices.length; i++) {
    const prev = prices[i - 1] as number;
    const cur = prices[i] as number;
    if (prev <= 0 || cur <= 0) throw new Error(`logReturns: non-positive price at index ${i}`);
    out.push(Math.log(cur / prev));
  }
  return out;
}

/** Simple (arithmetic) returns. Output length is prices.length - 1. */
export function simpleReturns(prices: readonly number[]): number[] {
  const out: number[] = [];
  for (let i = 1; i < prices.length; i++) {
    const prev = prices[i - 1] as number;
    if (prev === 0) throw new Error(`simpleReturns: zero price at index ${i - 1}`);
    out.push(((prices[i] as number) - prev) / prev);
  }
  return out;
}

/**
 * Quantile by linear interpolation between order statistics
 * (the "type 7" definition, matching numpy.percentile and R's default).
 */
export function quantile(xs: readonly number[], q: number): number {
  if (xs.length === 0) throw new Error("quantile: empty input");
  if (q < 0 || q > 1) throw new Error(`quantile: q must be in [0,1], got ${q}`);
  const s = [...xs].sort((a, b) => a - b);
  if (s.length === 1) return s[0] as number;
  const pos = (s.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  if (lo === hi) return s[lo] as number;
  const frac = pos - lo;
  return (s[lo] as number) * (1 - frac) + (s[hi] as number) * frac;
}

export function clamp(x: number, lo: number, hi: number): number {
  if (lo > hi) throw new Error(`clamp: lo ${lo} > hi ${hi}`);
  return Math.min(hi, Math.max(lo, x));
}

/**
 * Maps `x` from [lo, hi] onto [0, 1], clamped at both ends.
 * `lo > hi` is allowed and inverts the mapping (lower raw value scores higher).
 */
export function normalize(x: number, lo: number, hi: number): number {
  if (lo === hi) throw new Error("normalize: lo equals hi");
  return clamp((x - lo) / (hi - lo), 0, 1);
}

export function isFiniteNumber(x: unknown): x is number {
  return typeof x === "number" && Number.isFinite(x);
}

/** A short fingerprint of a text (FNV-1a), for noticing that something changed. */
export function fingerprint(text: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}
