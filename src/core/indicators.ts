/**
 * Technical indicators.
 *
 * Contract for every function in this file:
 *   - the returned array has EXACTLY the same length as the input, and
 *   - index i of the output is the value of the indicator as of bar i, or
 *     `null` if the indicator is not yet defined at bar i (warm-up).
 *
 * That contract is the point. Returning shortened arrays and re-aligning them at
 * the call site is the usual way backtests acquire a silent off-by-one look-ahead
 * bug, so no function here ever shortens a series.
 *
 * Smoothing conventions follow TradingView/Pine, because TradingView is our data
 * source and we want our numbers to reconcile with the charts:
 *   - EMA  : alpha = 2/(n+1), seeded with the SMA of the first n values.
 *   - RMA  : alpha = 1/n (Wilder), seeded with the SMA of the first n values.
 *   - TR[0] = high[0] - low[0] (no previous close available).
 *   - ATR  = RMA(TR, n), so the first ATR lands at index n-1.
 */

import { linregSlope, mean, stdev } from "./math.ts";

export type Series = (number | null)[];

export interface Bar {
  /** Bar open time, epoch milliseconds, UTC. */
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

function requirePeriod(period: number, name: string): void {
  if (!Number.isInteger(period) || period < 1) {
    throw new Error(`${name}: period must be a positive integer, got ${period}`);
  }
}

function filled(length: number): Series {
  return new Array<number | null>(length).fill(null);
}

/**
 * Runs a recursive smoother over the contiguous defined tail of `src` and maps the
 * result back onto the original indices. Used to chain indicators (e.g. the MACD
 * signal line is an EMA of the MACD line, which itself has a warm-up prefix).
 */
function onDefinedTail(src: Series, fn: (values: number[]) => Series): Series {
  const start = src.findIndex((v) => v !== null);
  const out = filled(src.length);
  if (start === -1) return out;
  const values: number[] = [];
  for (let i = start; i < src.length; i++) {
    const v = src[i];
    if (v === null || v === undefined) throw new Error(`onDefinedTail: gap in series at index ${i}`);
    values.push(v);
  }
  const inner = fn(values);
  for (let i = 0; i < inner.length; i++) out[start + i] = inner[i] as number | null;
  return out;
}

// --------------------------------------------------------------------------
// Moving averages
// --------------------------------------------------------------------------

/** Simple moving average. Window sums are computed directly, so there is no drift. */
export function sma(values: readonly number[], period: number): Series {
  requirePeriod(period, "sma");
  const out = filled(values.length);
  for (let i = period - 1; i < values.length; i++) {
    let total = 0;
    for (let j = i - period + 1; j <= i; j++) total += values[j] as number;
    out[i] = total / period;
  }
  return out;
}

/** Exponential moving average, alpha = 2/(period+1), seeded with an SMA. */
export function ema(values: readonly number[], period: number): Series {
  requirePeriod(period, "ema");
  const out = filled(values.length);
  if (values.length < period) return out;
  const alpha = 2 / (period + 1);
  let prev = mean(values.slice(0, period));
  out[period - 1] = prev;
  for (let i = period; i < values.length; i++) {
    prev = alpha * (values[i] as number) + (1 - alpha) * prev;
    out[i] = prev;
  }
  return out;
}

/**
 * Wilder's smoothing (RMA / SMMA), alpha = 1/period, seeded with an SMA.
 * Equivalent to an EMA of period 2*period-1; used by RSI, ATR and ADX.
 */
export function rma(values: readonly number[], period: number): Series {
  requirePeriod(period, "rma");
  const out = filled(values.length);
  if (values.length < period) return out;
  let prev = mean(values.slice(0, period));
  out[period - 1] = prev;
  for (let i = period; i < values.length; i++) {
    prev = (prev * (period - 1) + (values[i] as number)) / period;
    out[i] = prev;
  }
  return out;
}

// --------------------------------------------------------------------------
// Momentum
// --------------------------------------------------------------------------

/**
 * Wilder's RSI.
 *
 * Computed as 100 * avgGain / (avgGain + avgLoss), which is algebraically identical
 * to 100 - 100/(1 + avgGain/avgLoss) but cannot divide by zero when there are no
 * losses in the window. A perfectly flat window (no gains and no losses) is defined
 * as 50, i.e. neutral.
 *
 * The first value lands at index `period`: one bar is consumed by the first price
 * change, and `period` changes are averaged to seed the smoothing.
 */
export function rsi(closes: readonly number[], period = 14): Series {
  requirePeriod(period, "rsi");
  const out = filled(closes.length);
  if (closes.length < period + 1) return out;

  const gains: number[] = [];
  const losses: number[] = [];
  for (let i = 1; i < closes.length; i++) {
    const change = (closes[i] as number) - (closes[i - 1] as number);
    gains.push(Math.max(change, 0));
    losses.push(Math.max(-change, 0));
  }

  let avgGain = mean(gains.slice(0, period));
  let avgLoss = mean(losses.slice(0, period));
  out[period] = rsiFrom(avgGain, avgLoss);

  for (let k = period; k < gains.length; k++) {
    avgGain = (avgGain * (period - 1) + (gains[k] as number)) / period;
    avgLoss = (avgLoss * (period - 1) + (losses[k] as number)) / period;
    out[k + 1] = rsiFrom(avgGain, avgLoss);
  }
  return out;
}

function rsiFrom(avgGain: number, avgLoss: number): number {
  const total = avgGain + avgLoss;
  if (total === 0) return 50;
  return (100 * avgGain) / total;
}

export interface MacdResult {
  macd: Series;
  signal: Series;
  histogram: Series;
}

/** MACD line, signal line and histogram. The signal is an EMA of the MACD line. */
export function macd(
  closes: readonly number[],
  fastPeriod = 12,
  slowPeriod = 26,
  signalPeriod = 9,
): MacdResult {
  if (fastPeriod >= slowPeriod) {
    throw new Error(`macd: fastPeriod ${fastPeriod} must be less than slowPeriod ${slowPeriod}`);
  }
  const fast = ema(closes, fastPeriod);
  const slow = ema(closes, slowPeriod);
  const line = filled(closes.length);
  for (let i = 0; i < closes.length; i++) {
    const f = fast[i];
    const s = slow[i];
    if (f !== null && f !== undefined && s !== null && s !== undefined) line[i] = f - s;
  }
  const signal = onDefinedTail(line, (vs) => ema(vs, signalPeriod));
  const histogram = filled(closes.length);
  for (let i = 0; i < closes.length; i++) {
    const m = line[i];
    const s = signal[i];
    if (m !== null && m !== undefined && s !== null && s !== undefined) histogram[i] = m - s;
  }
  return { macd: line, signal, histogram };
}

/** Rate of change over `period` bars, in percent. */
export function roc(values: readonly number[], period: number): Series {
  requirePeriod(period, "roc");
  const out = filled(values.length);
  for (let i = period; i < values.length; i++) {
    const past = values[i - period] as number;
    if (past === 0) continue;
    out[i] = (((values[i] as number) - past) / past) * 100;
  }
  return out;
}

// --------------------------------------------------------------------------
// Volatility and range
// --------------------------------------------------------------------------

/** True range. TR[0] falls back to high - low because no previous close exists. */
export function trueRange(bars: readonly Bar[]): number[] {
  const out: number[] = [];
  for (let i = 0; i < bars.length; i++) {
    const b = bars[i] as Bar;
    if (i === 0) {
      out.push(b.high - b.low);
      continue;
    }
    const prevClose = (bars[i - 1] as Bar).close;
    out.push(
      Math.max(b.high - b.low, Math.abs(b.high - prevClose), Math.abs(b.low - prevClose)),
    );
  }
  return out;
}

/** Average true range, Wilder-smoothed. */
export function atr(bars: readonly Bar[], period = 14): Series {
  return rma(trueRange(bars), period);
}

export interface BollingerResult {
  middle: Series;
  upper: Series;
  lower: Series;
  /** (close - lower) / (upper - lower); 0 at the lower band, 1 at the upper band. */
  percentB: Series;
  /** (upper - lower) / middle, in percent. Low values mark a squeeze. */
  bandwidth: Series;
}

/**
 * Bollinger Bands. Uses the POPULATION standard deviation (divide by n), which is
 * the standard convention for this indicator and what TradingView reports.
 */
export function bollinger(closes: readonly number[], period = 20, k = 2): BollingerResult {
  requirePeriod(period, "bollinger");
  if (period < 2) throw new Error("bollinger: period must be at least 2");
  const middle = sma(closes, period);
  const upper = filled(closes.length);
  const lower = filled(closes.length);
  const percentB = filled(closes.length);
  const bandwidth = filled(closes.length);

  for (let i = period - 1; i < closes.length; i++) {
    const m = middle[i] as number;
    const window = closes.slice(i - period + 1, i + 1);
    const sd = stdev(window, 0);
    const up = m + k * sd;
    const lo = m - k * sd;
    upper[i] = up;
    lower[i] = lo;
    const width = up - lo;
    percentB[i] = width === 0 ? 0.5 : ((closes[i] as number) - lo) / width;
    bandwidth[i] = m === 0 ? null : (width / m) * 100;
  }
  return { middle, upper, lower, percentB, bandwidth };
}

/**
 * Annualised realised volatility in percent, from the sample standard deviation
 * (ddof = 1) of log returns over `period` bars, scaled by sqrt(barsPerYear).
 */
export function realizedVolatility(
  closes: readonly number[],
  period = 20,
  barsPerYear = 252,
): Series {
  requirePeriod(period, "realizedVolatility");
  if (period < 2) throw new Error("realizedVolatility: period must be at least 2");
  const out = filled(closes.length);
  for (let i = period; i < closes.length; i++) {
    const rets: number[] = [];
    for (let j = i - period + 1; j <= i; j++) {
      const prev = closes[j - 1] as number;
      const cur = closes[j] as number;
      if (prev <= 0 || cur <= 0) break;
      rets.push(Math.log(cur / prev));
    }
    if (rets.length !== period) continue;
    out[i] = stdev(rets, 1) * Math.sqrt(barsPerYear) * 100;
  }
  return out;
}

// --------------------------------------------------------------------------
// Trend strength
// --------------------------------------------------------------------------

export interface AdxResult {
  plusDI: Series;
  minusDI: Series;
  adx: Series;
}

/**
 * Directional movement index and ADX, Wilder's method.
 *
 * +DM and -DM are mutually exclusive: an inside bar produces zero for both, and an
 * outside bar credits only the larger of the two moves.
 *
 * Matches TradingView exactly on long histories. On listings with only a few
 * months of bars, TradingView seeds the recursion differently and the values
 * differ by up to about 2% (checked 2026-09-23); the gap decays with every bar.
 * The engine uses neither ADX nor DI, so this is kept for `npm run verify`.
 */
export function adx(bars: readonly Bar[], period = 14, adxPeriod = period): AdxResult {
  requirePeriod(period, "adx");
  requirePeriod(adxPeriod, "adx");
  const n = bars.length;
  const empty: AdxResult = { plusDI: filled(n), minusDI: filled(n), adx: filled(n) };
  if (n < 2) return empty;

  const tr = trueRange(bars).slice(1);
  const plusDM: number[] = [];
  const minusDM: number[] = [];
  for (let i = 1; i < n; i++) {
    const cur = bars[i] as Bar;
    const prev = bars[i - 1] as Bar;
    const up = cur.high - prev.high;
    const down = prev.low - cur.low;
    plusDM.push(up > down && up > 0 ? up : 0);
    minusDM.push(down > up && down > 0 ? down : 0);
  }

  const smTR = rma(tr, period);
  const smPlus = rma(plusDM, period);
  const smMinus = rma(minusDM, period);

  // These arrays start at bar index 1, so shift by one when writing back.
  const plusDI = filled(n);
  const minusDI = filled(n);
  const dx: Series = filled(n);

  for (let k = 0; k < smTR.length; k++) {
    const t = smTR[k];
    const p = smPlus[k];
    const m = smMinus[k];
    if (t === null || t === undefined || p === null || p === undefined) continue;
    if (m === null || m === undefined) continue;
    if (t === 0) continue;
    const pdi = (100 * p) / t;
    const mdi = (100 * m) / t;
    plusDI[k + 1] = pdi;
    minusDI[k + 1] = mdi;
    const denom = pdi + mdi;
    dx[k + 1] = denom === 0 ? 0 : (100 * Math.abs(pdi - mdi)) / denom;
  }

  const adxLine = onDefinedTail(dx, (vs) => rma(vs, adxPeriod));
  return { plusDI, minusDI, adx: adxLine };
}

// --------------------------------------------------------------------------
// Volume
// --------------------------------------------------------------------------

/**
 * Relative volume: current bar volume divided by the mean volume of the `period`
 * bars BEFORE it. The current bar is excluded from the baseline on purpose — including
 * it would dilute exactly the spike the ratio is meant to detect.
 */
export function relativeVolume(bars: readonly Bar[], period = 20): Series {
  requirePeriod(period, "relativeVolume");
  const out = filled(bars.length);
  for (let i = period; i < bars.length; i++) {
    let total = 0;
    for (let j = i - period; j < i; j++) total += (bars[j] as Bar).volume;
    const avg = total / period;
    if (avg <= 0) continue;
    out[i] = (bars[i] as Bar).volume / avg;
  }
  return out;
}

/** Average daily dollar volume over `period` bars, used for liquidity limits. */
export function averageDollarVolume(bars: readonly Bar[], period = 20): Series {
  requirePeriod(period, "averageDollarVolume");
  const out = filled(bars.length);
  for (let i = period - 1; i < bars.length; i++) {
    let total = 0;
    for (let j = i - period + 1; j <= i; j++) {
      const b = bars[j] as Bar;
      total += b.close * b.volume;
    }
    out[i] = total / period;
  }
  return out;
}

// --------------------------------------------------------------------------
// Price structure
// --------------------------------------------------------------------------

/** Rolling maximum of `values` over `period` bars, inclusive of the current bar. */
export function rollingMax(values: readonly number[], period: number): Series {
  requirePeriod(period, "rollingMax");
  const out = filled(values.length);
  for (let i = period - 1; i < values.length; i++) {
    let best = -Infinity;
    for (let j = i - period + 1; j <= i; j++) best = Math.max(best, values[j] as number);
    out[i] = best;
  }
  return out;
}

/** Rolling minimum of `values` over `period` bars, inclusive of the current bar. */
export function rollingMin(values: readonly number[], period: number): Series {
  requirePeriod(period, "rollingMin");
  const out = filled(values.length);
  for (let i = period - 1; i < values.length; i++) {
    let best = Infinity;
    for (let j = i - period + 1; j <= i; j++) best = Math.min(best, values[j] as number);
    out[i] = best;
  }
  return out;
}

/**
 * Percent distance from the rolling high of the last `period` bars.
 * Zero at a new high, negative below it.
 */
export function percentFromHigh(bars: readonly Bar[], period = 252): Series {
  const highs = rollingMax(bars.map((b) => b.high), period);
  const out = filled(bars.length);
  for (let i = 0; i < bars.length; i++) {
    const h = highs[i];
    if (h === null || h === undefined || h === 0) continue;
    out[i] = (((bars[i] as Bar).close - h) / h) * 100;
  }
  return out;
}

/** Percent distance above the rolling low of the last `period` bars. */
export function percentFromLow(bars: readonly Bar[], period = 252): Series {
  const lows = rollingMin(bars.map((b) => b.low), period);
  const out = filled(bars.length);
  for (let i = 0; i < bars.length; i++) {
    const l = lows[i];
    if (l === null || l === undefined || l === 0) continue;
    out[i] = (((bars[i] as Bar).close - l) / l) * 100;
  }
  return out;
}

export interface Pivot {
  /** Index of the pivot bar itself. */
  index: number;
  /** Index at which the pivot became known: index + right. Never look before this. */
  confirmedAt: number;
  price: number;
}

/**
 * Pivot highs: bar i is a pivot high when its high is the strict maximum of the
 * window [i-left, i+right].
 *
 * A pivot cannot be known until `right` further bars have printed, so every pivot
 * carries `confirmedAt`. Callers that ignore it are reading the future.
 */
export function pivotHighs(bars: readonly Bar[], left = 5, right = 5): Pivot[] {
  return findPivots(bars, left, right, "high");
}

/** Pivot lows, mirroring {@link pivotHighs}. */
export function pivotLows(bars: readonly Bar[], left = 5, right = 5): Pivot[] {
  return findPivots(bars, left, right, "low");
}

function findPivots(
  bars: readonly Bar[],
  left: number,
  right: number,
  side: "high" | "low",
): Pivot[] {
  if (!Number.isInteger(left) || left < 1) throw new Error("findPivots: left must be >= 1");
  if (!Number.isInteger(right) || right < 1) throw new Error("findPivots: right must be >= 1");
  const out: Pivot[] = [];
  for (let i = left; i < bars.length - right; i++) {
    const price = (bars[i] as Bar)[side];
    let isPivot = true;
    for (let j = i - left; j <= i + right; j++) {
      if (j === i) continue;
      const other = (bars[j] as Bar)[side];
      if (side === "high" ? other >= price : other <= price) {
        isPivot = false;
        break;
      }
    }
    if (isPivot) out.push({ index: i, confirmedAt: i + right, price });
  }
  return out;
}

/**
 * Nearest confirmed resistance above `price` and support below it, as of bar `asOf`.
 * Only pivots confirmed at or before `asOf` are considered.
 */
export function nearestLevels(
  bars: readonly Bar[],
  asOf: number,
  opts: { left?: number; right?: number; lookback?: number } = {},
): { resistance: number | null; support: number | null } {
  const left = opts.left ?? 5;
  const right = opts.right ?? 5;
  return levelsFromPivots(
    pivotHighs(bars, left, right),
    pivotLows(bars, left, right),
    (bars[asOf] as Bar).close,
    asOf,
    opts.lookback ?? 252,
  );
}

/**
 * Same lookup as {@link nearestLevels}, over pivots computed once for a whole
 * history. Pivots confirmed after `asOf` are skipped, so passing pivots found on
 * a longer history than `asOf` is safe.
 */
export function levelsFromPivots(
  highs: readonly Pivot[],
  lows: readonly Pivot[],
  price: number,
  asOf: number,
  lookback = 252,
): { resistance: number | null; support: number | null } {
  const from = Math.max(0, asOf - lookback);
  let resistance: number | null = null;
  for (const p of highs) {
    if (p.confirmedAt > asOf || p.index < from) continue;
    if (p.price > price && (resistance === null || p.price < resistance)) resistance = p.price;
  }
  let support: number | null = null;
  for (const p of lows) {
    if (p.confirmedAt > asOf || p.index < from) continue;
    if (p.price < price && (support === null || p.price > support)) support = p.price;
  }
  return { resistance, support };
}

/**
 * Slope of a series over its last `period` values, expressed as percent per bar
 * relative to the mean level of the window. Normalising by the level makes the
 * number comparable between a $5 stock and a $500 one.
 */
export function slopePercent(series: Series, asOf: number, period = 20): number | null {
  if (period < 2) throw new Error("slopePercent: period must be at least 2");
  if (asOf - period + 1 < 0) return null;
  const window: number[] = [];
  for (let i = asOf - period + 1; i <= asOf; i++) {
    const v = series[i];
    if (v === null || v === undefined) return null;
    window.push(v);
  }
  const level = mean(window);
  if (level === 0) return null;
  return (linregSlope(window) / Math.abs(level)) * 100;
}

/** Reads a series value at `index`, returning null for warm-up or out-of-range. */
export function valueAt(series: Series, index: number): number | null {
  if (index < 0 || index >= series.length) return null;
  const v = series[index];
  return v === undefined ? null : v;
}
