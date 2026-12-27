/**
 * Deterministic technical analysis: measurement, classification and scoring.
 *
 * Three rules this file follows without exception:
 *   1. Every score is a weighted sum of factors that each map one measurable
 *      quantity onto [0, 1] through a stated, monotone rule. Weights and periods
 *      come from config; each factor's breakpoints sit next to the factor.
 *   2. Every factor reports the raw number it saw, so the dashboard can show the
 *      evidence rather than a bare 87/100.
 *   3. Nothing reads a bar later than `asOf`.
 */

import type { TechnicalConfig } from "../config.ts";
import {
  atr,
  type Bar,
  levelsFromPivots,
  macd,
  percentFromHigh,
  type Pivot,
  pivotHighs,
  pivotLows,
  relativeVolume,
  rollingMax,
  rsi,
  type Series,
  sma,
  slopePercent,
  averageDollarVolume,
  valueAt,
} from "../core/indicators.ts";
import { normalize } from "../core/math.ts";

/** "dip" and "correcting" come from the correction strategy (dip.ts): a turn to buy, and one still awaited. */
export type SetupType = "breakout" | "pullback" | "continuation" | "dip" | "correcting" | "none";

export interface FactorScore {
  /** A weight's name in the strategy's weights. */
  name: string;
  /** Short label for the dashboard. */
  label: string;
  /** Normalised factor score in [0, 1]. */
  score: number;
  weight: number;
  /** weight * score * 100: how many of the 100 points this factor supplied. */
  contribution: number;
  /** The raw evidence behind the score, already formatted for display. */
  detail: string;
}

export interface TechnicalSnapshot {
  symbol: string;
  /** Index of the bar the analysis was made on. */
  barIndex: number;
  time: number;
  close: number;
  smaFast: number;
  smaMid: number;
  smaSlow: number;
  /** The periods those three averages were computed over, so consumers need not guess. */
  smaPeriods: { fast: number; mid: number; slow: number };
  /** Bars behind every other measure here, so labels shown to people and models never guess. */
  lookbacks: { rsi: number; atr: number; relativeVolume: number; momentum: number; shortMomentum: number; slope: number };
  /** Slope of the mid average over the last `lookbacks.slope` bars, percent of its level per bar. */
  smaMidSlopePct: number | null;
  rsi: number;
  atr: number;
  /** ATR as a percent of price: the natural daily move. */
  atrPct: number;
  relativeVolume: number;
  avgDollarVolume: number;
  pctFrom52wHigh: number;
  macdHistogram: number | null;
  /** Excess return over the benchmark across the momentum lookback, in percent. */
  relativeStrengthPct: number | null;
  returnPct: number;
  shortReturnPct: number;
  /** Distance above the fast SMA measured in ATR units. High means chasing. */
  overextensionAtr: number;
  resistance: number | null;
  support: number | null;
}

export interface SetupClassification {
  type: SetupType;
  /** Quality of the setup in [0, 1]; feeds the `setup` factor. */
  quality: number;
  /** One sentence in plain language, shown directly in the dashboard. */
  description: string;
}

export interface TechnicalResult {
  symbol: string;
  snapshot: TechnicalSnapshot;
  setup: SetupClassification;
  factors: FactorScore[];
  /** Weighted total out of 100. */
  score: number;
}

/** Binary search for the last bar at or before `time`. Returns -1 if none exists. */
export function indexAtOrBefore(bars: readonly Bar[], time: number): number {
  let lo = 0;
  let hi = bars.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if ((bars[mid] as Bar).time <= time) {
      found = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return found;
}

function percentReturn(bars: readonly Bar[], asOf: number, lookback: number): number | null {
  const from = asOf - lookback;
  if (from < 0) return null;
  const past = (bars[from] as Bar).close;
  if (past <= 0) return null;
  return (((bars[asOf] as Bar).close - past) / past) * 100;
}

/** Trading days in the 52-week window used for the distance-from-high measure. */
export const FIFTY_TWO_WEEKS = 252;

/** Bars over which the slope of the mid average is measured. */
const SLOPE_WINDOW = 20;

/** The minimum history `analyzeTechnical` needs before it will produce a result. */
export function requiredBars(config: TechnicalConfig): number {
  return Math.max(
    FIFTY_TWO_WEEKS,
    config.smaPeriods.slow,
    config.momentumLookback + 1,
    config.relativeVolumePeriod + 1,
    35, // MACD signal warm-up
  );
}

/**
 * Every indicator series for one symbol, computed once over its whole history.
 *
 * Reading these at bar i is equivalent to recomputing on bars[0..i] because every
 * indicator is causal (the no-look-ahead tests prove it), which is what lets the
 * backtest evaluate hundreds of days without recomputing hundreds of times.
 */
export interface PreparedSeries {
  length: number;
  smaFast: Series;
  smaMid: Series;
  smaSlow: Series;
  rsiSeries: Series;
  atrSeries: Series;
  rvolSeries: Series;
  advSeries: Series;
  pctFromHighSeries: Series;
  macdHist: Series;
  high20: Series;
  pivotHighs: Pivot[];
  pivotLows: Pivot[];
}

export function prepareTechnical(bars: readonly Bar[], config: TechnicalConfig): PreparedSeries {
  const closes = bars.map((b) => b.close);
  return {
    length: bars.length,
    smaFast: sma(closes, config.smaPeriods.fast),
    smaMid: sma(closes, config.smaPeriods.mid),
    smaSlow: sma(closes, config.smaPeriods.slow),
    rsiSeries: rsi(closes, config.rsiPeriod),
    atrSeries: atr(bars, config.atrPeriod),
    rvolSeries: relativeVolume(bars, config.relativeVolumePeriod),
    advSeries: averageDollarVolume(bars, config.relativeVolumePeriod),
    pctFromHighSeries: percentFromHigh(bars, FIFTY_TWO_WEEKS),
    macdHist: macd(closes).histogram,
    high20: rollingMax(
      bars.map((b) => b.high),
      20,
    ),
    pivotHighs: pivotHighs(bars, config.pivotLeft, config.pivotRight),
    pivotLows: pivotLows(bars, config.pivotLeft, config.pivotRight),
  };
}

/**
 * Full technical analysis of `symbol` as of bar `asOf`.
 *
 * Returns null when history is too short for the configured periods rather than
 * scoring on partially warmed-up indicators.
 */
export function analyzeTechnical(
  symbol: string,
  bars: readonly Bar[],
  benchmarkBars: readonly Bar[] | null,
  config: TechnicalConfig,
  asOf: number = bars.length - 1,
): TechnicalResult | null {
  if (asOf < 0 || asOf >= bars.length) return null;
  const history = bars.slice(0, asOf + 1);
  return analyzeAt(symbol, history, prepareTechnical(history, config), benchmarkBars, config, asOf);
}

/**
 * Technical analysis at bar `asOf`, reading series prepared by {@link prepareTechnical}.
 * `bars` and `series` may extend past `asOf`; nothing beyond it is read.
 */
export function analyzeAt(
  symbol: string,
  bars: readonly Bar[],
  series: PreparedSeries,
  benchmarkBars: readonly Bar[] | null,
  config: TechnicalConfig,
  asOf: number,
): TechnicalResult | null {
  if (series.length !== bars.length) {
    throw new Error(`analyzeAt: series prepared for ${series.length} bars, given ${bars.length}`);
  }
  if (asOf < 0 || asOf >= bars.length) return null;
  if (asOf + 1 < requiredBars(config)) return null;

  const bar = bars[asOf] as Bar;
  const close = bar.close;

  const smaFast = valueAt(series.smaFast, asOf);
  const smaMid = valueAt(series.smaMid, asOf);
  const smaSlow = valueAt(series.smaSlow, asOf);
  const rsiValue = valueAt(series.rsiSeries, asOf);
  const atrValue = valueAt(series.atrSeries, asOf);
  const rvol = valueAt(series.rvolSeries, asOf);
  const advValue = valueAt(series.advSeries, asOf);
  const pctFromHigh = valueAt(series.pctFromHighSeries, asOf);

  if (
    smaFast === null ||
    smaMid === null ||
    smaSlow === null ||
    rsiValue === null ||
    atrValue === null ||
    rvol === null ||
    advValue === null ||
    pctFromHigh === null
  ) {
    return null;
  }

  const returnPct = percentReturn(bars, asOf, config.momentumLookback);
  const shortReturnPct = percentReturn(bars, asOf, config.shortMomentumLookback);
  if (returnPct === null || shortReturnPct === null) return null;

  const levels = levelsFromPivots(series.pivotHighs, series.pivotLows, close, asOf);

  const atrPct = close === 0 ? 0 : (atrValue / close) * 100;
  const overextensionAtr = atrValue === 0 ? 0 : (close - smaFast) / atrValue;

  const snapshot: TechnicalSnapshot = {
    symbol,
    barIndex: asOf,
    time: bar.time,
    close,
    smaFast,
    smaMid,
    smaSlow,
    smaPeriods: { ...config.smaPeriods },
    lookbacks: {
      rsi: config.rsiPeriod,
      atr: config.atrPeriod,
      relativeVolume: config.relativeVolumePeriod,
      momentum: config.momentumLookback,
      shortMomentum: config.shortMomentumLookback,
      slope: SLOPE_WINDOW,
    },
    smaMidSlopePct: slopePercent(series.smaMid, asOf, SLOPE_WINDOW),
    rsi: rsiValue,
    atr: atrValue,
    atrPct,
    relativeVolume: rvol,
    avgDollarVolume: advValue,
    pctFrom52wHigh: pctFromHigh,
    macdHistogram: valueAt(series.macdHist, asOf),
    relativeStrengthPct: relativeStrength(bars, benchmarkBars, asOf, config.momentumLookback),
    returnPct,
    shortReturnPct,
    overextensionAtr,
    resistance: levels.resistance,
    support: levels.support,
  };

  const setup = classifySetup(snapshot, series, asOf, config);
  const factors = scoreFactors(snapshot, setup, config);
  const score = factors.reduce((acc, f) => acc + f.contribution, 0);

  return { symbol, snapshot, setup, factors, score };
}

/**
 * Excess return over the benchmark across `lookback` bars.
 *
 * The benchmark is aligned by TIMESTAMP, not by index: two symbols can have
 * different bar counts after halts or listing gaps, and comparing bar N of one to
 * bar N of the other silently compares different dates.
 */
export function relativeStrength(
  bars: readonly Bar[],
  benchmarkBars: readonly Bar[] | null,
  asOf: number,
  lookback: number,
): number | null {
  if (benchmarkBars === null || benchmarkBars.length === 0) return null;
  const stockNow = (bars[asOf] as Bar).close;
  const fromIndex = asOf - lookback;
  if (fromIndex < 0) return null;
  const stockThen = (bars[fromIndex] as Bar).close;

  const benchNowIndex = indexAtOrBefore(benchmarkBars, (bars[asOf] as Bar).time);
  const benchThenIndex = indexAtOrBefore(benchmarkBars, (bars[fromIndex] as Bar).time);
  if (benchNowIndex < 0 || benchThenIndex < 0 || benchNowIndex === benchThenIndex) return null;

  const benchNow = (benchmarkBars[benchNowIndex] as Bar).close;
  const benchThen = (benchmarkBars[benchThenIndex] as Bar).close;
  if (stockThen <= 0 || benchThen <= 0) return null;

  // Ratio of growth factors, so the result is a clean excess return rather than a
  // difference of percentages.
  return ((stockNow / stockThen) / (benchNow / benchThen) - 1) * 100;
}

function classifySetup(
  s: TechnicalSnapshot,
  series: PreparedSeries,
  asOf: number,
  config: TechnicalConfig,
): SetupClassification {
  const trendIntact = s.close > s.smaSlow && s.smaMid > s.smaSlow;
  if (!trendIntact) {
    return {
      type: "none",
      quality: 0,
      description: "The long-term trend is not intact, so no setup is recognised.",
    };
  }

  const extended = s.overextensionAtr > config.overextendedAtr;
  const recentHigh = valueAt(series.high20, asOf);

  // Breakout: pressing against, or just through, the nearest confirmed swing high.
  if (s.resistance !== null) {
    const distancePct = ((s.resistance - s.close) / s.close) * 100;
    if (distancePct <= 3 && distancePct >= -1) {
      const proximity = normalize(3 - distancePct, 0, 4);
      const volume = normalize(s.relativeVolume, 1, 2.5);
      const room = extended ? 0.3 : 1;
      return {
        type: "breakout",
        quality: clamp01(0.45 * proximity + 0.35 * volume + 0.2 * room),
        description:
          `Price is ${distancePct.toFixed(1)}% from the ${s.resistance.toFixed(2)} level it ` +
          `has failed at before, on ${s.relativeVolume.toFixed(2)}x normal volume.`,
      };
    }
  }

  // Blue sky: no confirmed level overhead and pressing the 52-week high.
  if (s.resistance === null && s.pctFrom52wHigh > -2) {
    const volume = normalize(s.relativeVolume, 1, 2.5);
    return {
      type: "breakout",
      quality: clamp01(0.6 * volume + (extended ? 0.1 : 0.4)),
      description:
        `Price is within ${Math.abs(s.pctFrom52wHigh).toFixed(1)}% of its 52-week high with no ` +
        `prior level overhead.`,
    };
  }

  // Pullback: an intact uptrend giving back ground on fading volume.
  if (recentHigh !== null && s.atr > 0 && s.close > s.smaMid) {
    const depthAtr = (recentHigh - s.close) / s.atr;
    const recentVolume = meanOf(series.rvolSeries, asOf - 4, asOf);
    if (depthAtr >= 1 && depthAtr <= 5) {
      // Best around 2 ATR deep with RSI near the middle and volume drying up.
      const depthFit = 1 - Math.min(1, Math.abs(depthAtr - 2) / 3);
      const rsiFit = 1 - Math.min(1, Math.abs(s.rsi - 50) / 25);
      const volumeFading = recentVolume === null ? 0.5 : normalize(recentVolume, 1.3, 0.6);
      return {
        type: "pullback",
        quality: clamp01(0.4 * depthFit + 0.3 * rsiFit + 0.3 * volumeFading),
        description:
          `The trend is intact and price has eased ${depthAtr.toFixed(1)} average daily ranges ` +
          `off its recent high, with RSI at ${s.rsi.toFixed(0)}.`,
      };
    }
  }

  // Continuation: trending cleanly, but not at a specific decision point.
  if (s.close > s.smaFast && s.smaFast > s.smaMid) {
    return {
      type: "continuation",
      quality: extended ? 0.2 : 0.5,
      description: extended
        ? "The trend is healthy but price is stretched well above its short-term average."
        : "The trend is healthy, without a specific entry trigger right now.",
    };
  }

  return {
    type: "none",
    quality: 0.1,
    description: "The trend is intact but there is no recognisable entry pattern.",
  };
}

export function clamp01(x: number): number {
  return Math.min(1, Math.max(0, x));
}

/** Enough daily movement to pay for the risk, not so much it cannot be sized: 1 inside the band, decaying outside. */
export function volatilityFit(atrPct: number, [atrLo, atrHi]: readonly [number, number]): number {
  if (atrPct < atrLo) return normalize(atrPct, 0, atrLo);
  if (atrPct > atrHi) return normalize(atrPct, atrHi * 2.5, atrHi);
  return 1;
}

function meanOf(series: Series, from: number, to: number): number | null {
  const values: number[] = [];
  for (let i = Math.max(0, from); i <= to; i++) {
    const v = series[i];
    if (v === null || v === undefined) continue;
    values.push(v);
  }
  if (values.length === 0) return null;
  return values.reduce((a, b) => a + b, 0) / values.length;
}

function scoreFactors(
  s: TechnicalSnapshot,
  setup: SetupClassification,
  config: TechnicalConfig,
): FactorScore[] {
  const w = config.weights;
  const p = s.smaPeriods;

  // --- Trend: alignment of the three averages, their slope, and room above the slow one.
  const aligned = s.smaFast > s.smaMid && s.smaMid > s.smaSlow;
  const partiallyAligned = s.smaFast > s.smaMid || s.smaMid > s.smaSlow;
  const alignmentScore = aligned ? 1 : partiallyAligned ? 0.5 : 0;
  const aboveSlowPct = s.smaSlow === 0 ? 0 : ((s.close - s.smaSlow) / s.smaSlow) * 100;
  const distanceScore = normalize(aboveSlowPct, 0, 25);
  const slopeScore = s.smaMidSlopePct === null ? 0.5 : normalize(s.smaMidSlopePct, 0, 0.3);
  const trendScore = 0.5 * alignmentScore + 0.2 * distanceScore + 0.3 * slopeScore;

  // --- Relative strength: excess return over the benchmark, not raw return.
  const rsScore =
    s.relativeStrengthPct === null ? 0.5 : normalize(s.relativeStrengthPct, -5, 25);

  // --- Momentum: medium and short horizon returns, plus MACD direction.
  const mediumScore = normalize(s.returnPct, -10, 40);
  const shortScore = normalize(s.shortReturnPct, -5, 20);
  const macdScore = s.macdHistogram === null ? 0.5 : s.macdHistogram > 0 ? 1 : 0;
  const momentumScore = 0.5 * mediumScore + 0.3 * shortScore + 0.2 * macdScore;

  // --- Volume: participation today against the baseline, and absolute tradability.
  const rvolScore = normalize(s.relativeVolume, 0.8, 2.5);
  // Dollar volume spans orders of magnitude, so it is scored on a log scale.
  const liquidityScore =
    s.avgDollarVolume <= 0
      ? 0
      : normalize(Math.log10(s.avgDollarVolume), Math.log10(5_000_000), Math.log10(500_000_000));
  const volumeScore = 0.6 * rvolScore + 0.4 * liquidityScore;

  const [atrLo, atrHi] = config.idealAtrPctRange;
  const volatilityScore = volatilityFit(s.atrPct, config.idealAtrPctRange);

  return [
    {
      name: "trend",
      label: "Trend",
      score: clamp01(trendScore),
      weight: w.trend,
      contribution: clamp01(trendScore) * w.trend * 100,
      detail: aligned
        ? `${p.fast} > ${p.mid} > ${p.slow}-day averages, price ${aboveSlowPct.toFixed(0)}% above the ${p.slow}-day`
        : `Averages not fully stacked; price ${aboveSlowPct.toFixed(0)}% from the ${p.slow}-day`,
    },
    {
      name: "relativeStrength",
      label: "vs market",
      score: clamp01(rsScore),
      weight: w.relativeStrength,
      contribution: clamp01(rsScore) * w.relativeStrength * 100,
      detail:
        s.relativeStrengthPct === null
          ? "No benchmark data available"
          : `${s.relativeStrengthPct >= 0 ? "+" : ""}${s.relativeStrengthPct.toFixed(1)}% vs the market over ${config.momentumLookback} days`,
    },
    {
      name: "momentum",
      label: "Momentum",
      score: clamp01(momentumScore),
      weight: w.momentum,
      contribution: clamp01(momentumScore) * w.momentum * 100,
      detail: `${s.returnPct >= 0 ? "+" : ""}${s.returnPct.toFixed(1)}% over ${config.momentumLookback} days, ${s.shortReturnPct >= 0 ? "+" : ""}${s.shortReturnPct.toFixed(1)}% over ${config.shortMomentumLookback}`,
    },
    {
      name: "volume",
      label: "Volume",
      score: clamp01(volumeScore),
      weight: w.volume,
      contribution: clamp01(volumeScore) * w.volume * 100,
      detail: `${s.relativeVolume.toFixed(2)}x normal, ${formatMoney(s.avgDollarVolume)} traded daily`,
    },
    {
      name: "setup",
      label: "Setup",
      score: clamp01(setup.quality),
      weight: w.setup,
      contribution: clamp01(setup.quality) * w.setup * 100,
      detail: setup.description,
    },
    {
      name: "volatilityFit",
      label: "Volatility",
      score: clamp01(volatilityScore),
      weight: w.volatilityFit,
      contribution: clamp01(volatilityScore) * w.volatilityFit * 100,
      detail: `Typical daily move ${s.atrPct.toFixed(1)}% (target ${atrLo}-${atrHi}%)`,
    },
  ];
}

export function formatMoney(value: number): string {
  if (value >= 1e9) return `$${(value / 1e9).toFixed(1)}B`;
  if (value >= 1e6) return `$${(value / 1e6).toFixed(0)}M`;
  if (value >= 1e3) return `$${(value / 1e3).toFixed(0)}K`;
  return `$${value.toFixed(0)}`;
}
