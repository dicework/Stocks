/**
 * The correction strategy: growth leaders bought while they correct, at the first
 * sign the correction is ending, instead of after the trend has resumed.
 *
 * As of the bar evaluated, and never later, a candidate needs:
 *   - the long-term uptrend intact: close above the slow average, mid above slow;
 *   - leadership: its recent high (`highLookback` bars) within `leaderWithinPct`
 *     of its 52-week high, so this is a leader resting, not a laggard bouncing;
 *   - a correction: the low of the last `lowLookback` bars sits `minDepthPct` to
 *     `maxDepthPct` below that recent high;
 *   - the trigger chosen in `trigger` (see config.ts).
 *
 * The trade plan reuses the momentum strategy's risk rules unchanged. The stop goes
 * just under the correction's low, which becomes the snapshot's support, except for
 * the oversold-close trigger: its low may still be forming, so it gets the
 * volatility stop. Targets are capped by the nearest confirmed resistance as usual,
 * so a dip with a lower high close overhead waits.
 */

import type { DipConfig, DipTrigger, TechnicalConfig } from "../config.ts";
import { type Bar, rollingMax, rollingMin, rsi, type Series, valueAt } from "../core/indicators.ts";
import { normalize } from "../core/math.ts";
import {
  analyzeAt,
  clamp01,
  FIFTY_TWO_WEEKS,
  type FactorScore,
  type PreparedSeries,
  prepareTechnical,
  relativeStrength,
  type SetupClassification,
  type TechnicalResult,
  type TechnicalSnapshot,
  volatilityFit,
} from "./technical.ts";

/** The series the correction rules read, computed once over a symbol's whole history. */
export interface DipSeries {
  length: number;
  rsi2: Series;
  /** Highest high of the last `highLookback` bars. */
  recentHigh: Series;
  yearHigh: Series;
  /** Lowest low of the last `lowLookback` bars: the correction's low so far. */
  correctionLow: Series;
}

export function prepareDip(bars: readonly Bar[], config: DipConfig): DipSeries {
  const highs = bars.map((b) => b.high);
  return {
    length: bars.length,
    rsi2: rsi(
      bars.map((b) => b.close),
      2,
    ),
    recentHigh: rollingMax(highs, config.highLookback),
    yearHigh: rollingMax(highs, FIFTY_TWO_WEEKS),
    correctionLow: rollingMin(
      bars.map((b) => b.low),
      config.lowLookback,
    ),
  };
}

/** The correction analysis of `symbol` as of bar `asOf`; null on history too short to judge. */
export function analyzeDip(
  symbol: string,
  bars: readonly Bar[],
  benchmarkBars: readonly Bar[] | null,
  technical: TechnicalConfig,
  dip: DipConfig,
  asOf: number = bars.length - 1,
): TechnicalResult | null {
  if (asOf < 0 || asOf >= bars.length) return null;
  const history = bars.slice(0, asOf + 1);
  return analyzeDipAt(symbol, history, prepareTechnical(history, technical), prepareDip(history, dip), benchmarkBars, technical, dip, asOf);
}

/** As {@link analyzeDip}, reading prepared series that may extend past `asOf`; nothing beyond it is read. */
export function analyzeDipAt(
  symbol: string,
  bars: readonly Bar[],
  series: PreparedSeries,
  dipSeries: DipSeries,
  benchmarkBars: readonly Bar[] | null,
  technical: TechnicalConfig,
  dip: DipConfig,
  asOf: number,
): TechnicalResult | null {
  if (dipSeries.length !== bars.length) {
    throw new Error(`analyzeDipAt: dip series prepared for ${dipSeries.length} bars, given ${bars.length}`);
  }
  const base = analyzeAt(symbol, bars, series, benchmarkBars, technical, asOf);
  if (base === null || asOf < 1) return null;
  const recentHigh = valueAt(dipSeries.recentHigh, asOf);
  const yearHigh = valueAt(dipSeries.yearHigh, asOf);
  const low = valueAt(dipSeries.correctionLow, asOf);
  if (recentHigh === null || yearHigh === null || low === null || recentHigh <= 0 || yearHigh <= 0) return null;

  const snapshot: TechnicalSnapshot = { ...base.snapshot, support: dip.trigger === "oversold-close" ? null : low };
  const m: Measures = {
    recentHigh,
    yearHigh,
    low,
    depthPct: ((recentHigh - low) / recentHigh) * 100,
    turn: turnQuality(bars[asOf] as Bar, snapshot.relativeVolume),
  };
  const setup = classify(bars, snapshot, series, dipSeries, asOf, dip, m);
  const factors = scoreDip(bars, snapshot, benchmarkBars, asOf, technical, dip, m);
  return { symbol, snapshot, setup, factors, score: factors.reduce((acc, f) => acc + f.contribution, 0) };
}

interface Measures {
  recentHigh: number;
  yearHigh: number;
  low: number;
  /** How far the correction's low sits below the recent high, in percent. */
  depthPct: number;
  /** How convincingly today turned up, in [0, 1]. */
  turn: number;
}

/** A strong close on heavy volume says buyers took over; a close at the low on thin volume says nothing yet. */
function turnQuality(bar: Bar, relativeVolume: number): number {
  const range = bar.high - bar.low;
  const closeLocation = range > 0 ? (bar.close - bar.low) / range : 0.5;
  return clamp01(0.5 * closeLocation + 0.5 * normalize(relativeVolume, 0.8, 2));
}

const WAITING_FOR: Record<DipTrigger, (s: TechnicalSnapshot, dip: DipConfig) => string> = {
  "oversold-close": (_s, dip) => `a deeply oversold close (2-day RSI at or below ${dip.oversoldRsi2})`,
  "reversal-day": () => "an oversold day followed by a close above the previous day's high",
  "reclaim-fast": (s) => `a close back above its ${s.smaPeriods.fast}-day average ($${s.smaFast.toFixed(2)})`,
};

function classify(
  bars: readonly Bar[],
  s: TechnicalSnapshot,
  series: PreparedSeries,
  dipSeries: DipSeries,
  asOf: number,
  dip: DipConfig,
  m: Measures,
): SetupClassification {
  const p = s.smaPeriods;
  const none = (description: string): SetupClassification => ({ type: "none", quality: 0, description });
  if (!(s.close > s.smaSlow && s.smaMid > s.smaSlow)) {
    return none(
      `The long-term uptrend is not intact: it needs a close above the ${p.slow}-day average, with the ${p.mid}-day above the ${p.slow}-day.`,
    );
  }
  const offYearHigh = ((m.yearHigh - m.recentHigh) / m.yearHigh) * 100;
  if (offYearHigh > dip.leaderWithinPct) {
    return none(`Its recent high is ${offYearHigh.toFixed(0)}% below its 52-week high: not a leader in a correction.`);
  }
  if (m.depthPct < dip.minDepthPct) {
    return none(`Only ${m.depthPct.toFixed(1)}% below its recent high: an ordinary pullback, which the momentum list covers.`);
  }
  if (m.depthPct > dip.maxDepthPct) {
    return none(`${m.depthPct.toFixed(0)}% below its recent high: deeper than a healthy correction, so the trend may be breaking.`);
  }

  const from = `${m.depthPct.toFixed(1)}% below its recent high of $${m.recentHigh.toFixed(2)}`;
  const bar = bars[asOf] as Bar;
  const previous = bars[asOf - 1] as Bar;
  const rsi2 = valueAt(dipSeries.rsi2, asOf);
  if (dip.trigger === "oversold-close" && rsi2 !== null && rsi2 <= dip.oversoldRsi2) {
    return {
      type: "dip",
      quality: m.turn,
      description:
        `The correction reached ${from}, and today it closed deeply oversold (2-day RSI ${rsi2.toFixed(0)}; ` +
        `${dip.oversoldRsi2} or lower counts): an early entry, before any bounce.`,
    };
  }
  if (dip.trigger === "reversal-day" && bar.close > previous.high) {
    for (let k = asOf - 1; k >= Math.max(0, asOf - dip.oversoldWithinBars); k--) {
      const r = valueAt(dipSeries.rsi2, k);
      if (r !== null && r <= dip.oversoldRsi2) {
        const ago = asOf - k;
        return {
          type: "dip",
          quality: m.turn,
          description:
            `The correction reached ${from}. It was oversold ${ago} day${ago === 1 ? "" : "s"} ago, and today it closed ` +
            "above the previous day's high: the first sign the selling is done.",
        };
      }
    }
  }
  if (dip.trigger === "reclaim-fast") {
    const fastBefore = valueAt(series.smaFast, asOf - 1);
    if (fastBefore !== null && previous.close <= fastBefore && bar.close > s.smaFast) {
      return {
        type: "dip",
        quality: m.turn,
        description: `The correction reached ${from}, and today it closed back above its ${p.fast}-day average.`,
      };
    }
  }
  return {
    type: "correcting",
    quality: 0.3,
    description: `In a correction, ${from}. Waiting for ${WAITING_FOR[dip.trigger](s, dip)}.`,
  };
}

function scoreDip(
  bars: readonly Bar[],
  s: TechnicalSnapshot,
  benchmarkBars: readonly Bar[] | null,
  asOf: number,
  technical: TechnicalConfig,
  dip: DipConfig,
  m: Measures,
): FactorScore[] {
  const w = dip.weights;
  const p = s.smaPeriods;

  // --- Trend: how much room is left above the slow average, and whether the mid one still rises.
  const aboveSlowPct = s.smaSlow === 0 ? 0 : ((s.close - s.smaSlow) / s.smaSlow) * 100;
  const slopeScore = s.smaMidSlopePct === null ? 0.5 : normalize(s.smaMidSlopePct, 0, 0.3);
  const trendScore = 0.5 * normalize(aboveSlowPct, 0, 20) + 0.5 * slopeScore;

  // --- Leadership: strength against the market over the months before, dip included.
  const rs = relativeStrength(bars, benchmarkBars, asOf, dip.leadershipLookback);
  const leadershipScore = rs === null ? 0.5 : normalize(rs, -5, 40);

  // --- Depth: the less a leader gives back, the stronger it is; the band's edges score 1 and 0.
  const depthScore = normalize(m.depthPct, dip.maxDepthPct, dip.minDepthPct);

  const volatilityScore = volatilityFit(s.atrPct, technical.idealAtrPctRange);
  const bar = bars[asOf] as Bar;
  const factor = (name: keyof DipConfig["weights"], label: string, score: number, detail: string): FactorScore => ({
    name,
    label,
    score: clamp01(score),
    weight: w[name],
    contribution: clamp01(score) * w[name] * 100,
    detail,
  });
  return [
    factor("trend", "Trend", trendScore, `Price ${aboveSlowPct.toFixed(0)}% above the ${p.slow}-day average; ${p.mid}-day average ${slopeScore >= 0.5 ? "rising" : "flattening"}`),
    factor(
      "leadership",
      "vs market",
      leadershipScore,
      rs === null ? "No benchmark data available" : `${rs >= 0 ? "+" : ""}${rs.toFixed(1)}% vs the market over ${dip.leadershipLookback} days`,
    ),
    factor("depth", "Depth", depthScore, `Correction low ${m.depthPct.toFixed(1)}% below the recent high of $${m.recentHigh.toFixed(2)} (shallower is stronger)`),
    factor(
      "turn",
      "Turn",
      m.turn,
      `Closed ${bar.high > bar.low ? `${(((bar.close - bar.low) / (bar.high - bar.low)) * 100).toFixed(0)}% up the day's range` : "on a flat day"} on ${s.relativeVolume.toFixed(2)}x normal volume`,
    ),
    factor("volatilityFit", "Volatility", volatilityScore, `Typical daily move ${s.atrPct.toFixed(1)}% (target ${technical.idealAtrPctRange[0]}-${technical.idealAtrPctRange[1]}%)`),
  ];
}
