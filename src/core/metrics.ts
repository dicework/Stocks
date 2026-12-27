/**
 * Performance statistics for an equity curve and a set of closed trades.
 *
 * Annualisation uses 252 trading days. Sharpe and Sortino use the SAMPLE standard
 * deviation (ddof = 1); the population form flatters short samples.
 *
 * `significance` exists because the headline numbers below are the ones most easily
 * fooled by a small sample. A 61% win rate over 30 trades is noise, and the report
 * should say so rather than let the number stand on its own.
 */

import { mean, stdev } from "./math.ts";

export const TRADING_DAYS_PER_YEAR = 252;

/**
 * Below this many closed trades no verdict is offered at all. The normal
 * approximation used for the p-value is not trustworthy on smaller samples, and
 * neither is the intuition that reads a good-looking win rate as an edge.
 */
export const MIN_TRADES_FOR_INFERENCE = 30;

export interface EquityPoint {
  /** Epoch milliseconds, UTC. */
  time: number;
  equity: number;
}

export interface ClosedTrade {
  symbol: string;
  entryTime: number;
  exitTime: number;
  entry: number;
  exit: number;
  stop: number;
  shares: number;
  side: "long" | "short";
  /** Realised profit in account currency, net of costs. */
  pnl: number;
  /** Realised profit in units of the risk originally taken. */
  r: number;
  exitReason: string;
}

export interface DrawdownInfo {
  /** Worst peak-to-trough decline as a positive fraction (0.25 means -25%). */
  maxDrawdown: number;
  peakTime: number | null;
  troughTime: number | null;
  /** Time from peak to trough, in days. */
  drawdownDays: number | null;
  /** Time from peak back to a new high, in days; null if never recovered. */
  recoveryDays: number | null;
}

export interface Significance {
  trades: number;
  /** t = mean(R) / (sd(R) / sqrt(n)). */
  tStatistic: number | null;
  /** Two-sided p-value for mean R = 0, from a normal approximation. */
  pValue: number | null;
  /**
   * Trades needed to detect the observed edge at p < 0.05, given the observed
   * spread of R. Compare against `trades` before believing the headline numbers.
   */
  tradesNeeded: number | null;
  verdict: "insufficient-sample" | "suggestive" | "significant";
}

export interface PerformanceReport {
  startEquity: number;
  endEquity: number;
  totalReturnPct: number;
  cagrPct: number | null;
  annualisedVolatilityPct: number | null;
  sharpe: number | null;
  sortino: number | null;
  calmar: number | null;
  drawdown: DrawdownInfo;
  trades: number;
  winRatePct: number | null;
  profitFactor: number | null;
  expectancyR: number | null;
  averageWinR: number | null;
  averageLossR: number | null;
  payoffRatio: number | null;
  averageHoldingDays: number | null;
  significance: Significance;
}

const MS_PER_DAY = 86_400_000;

function periodicReturns(curve: readonly EquityPoint[]): number[] {
  const out: number[] = [];
  for (let i = 1; i < curve.length; i++) {
    const prev = (curve[i - 1] as EquityPoint).equity;
    const cur = (curve[i] as EquityPoint).equity;
    if (prev <= 0) throw new Error(`periodicReturns: non-positive equity at index ${i - 1}`);
    out.push(cur / prev - 1);
  }
  return out;
}

/** Worst peak-to-trough decline, with the dates that bound it. */
export function maxDrawdown(curve: readonly EquityPoint[]): DrawdownInfo {
  const empty: DrawdownInfo = {
    maxDrawdown: 0,
    peakTime: null,
    troughTime: null,
    drawdownDays: null,
    recoveryDays: null,
  };
  if (curve.length === 0) return empty;

  let peak = (curve[0] as EquityPoint).equity;
  let peakIndex = 0;
  let worst = 0;
  let worstPeakIndex = 0;
  let worstTroughIndex = 0;

  for (let i = 0; i < curve.length; i++) {
    const point = curve[i] as EquityPoint;
    if (point.equity > peak) {
      peak = point.equity;
      peakIndex = i;
      continue;
    }
    if (peak <= 0) continue;
    const dd = (peak - point.equity) / peak;
    if (dd > worst) {
      worst = dd;
      worstPeakIndex = peakIndex;
      worstTroughIndex = i;
    }
  }

  if (worst === 0) return empty;

  const peakPoint = curve[worstPeakIndex] as EquityPoint;
  const troughPoint = curve[worstTroughIndex] as EquityPoint;

  let recoveryDays: number | null = null;
  for (let i = worstTroughIndex + 1; i < curve.length; i++) {
    const point = curve[i] as EquityPoint;
    if (point.equity >= peakPoint.equity) {
      recoveryDays = (point.time - peakPoint.time) / MS_PER_DAY;
      break;
    }
  }

  return {
    maxDrawdown: worst,
    peakTime: peakPoint.time,
    troughTime: troughPoint.time,
    drawdownDays: (troughPoint.time - peakPoint.time) / MS_PER_DAY,
    recoveryDays,
  };
}

/**
 * Compound annual growth rate from the first and last equity points, using actual
 * calendar time. Returns null for a curve shorter than a week, where the figure
 * would be an extrapolation rather than a measurement.
 */
export function cagr(curve: readonly EquityPoint[]): number | null {
  if (curve.length < 2) return null;
  const first = curve[0] as EquityPoint;
  const last = curve[curve.length - 1] as EquityPoint;
  const years = (last.time - first.time) / MS_PER_DAY / 365.25;
  if (years < 7 / 365.25) return null;
  if (first.equity <= 0 || last.equity <= 0) return null;
  return Math.pow(last.equity / first.equity, 1 / years) - 1;
}

/** Annualised Sharpe ratio from periodic returns and an annual risk-free rate. */
export function sharpeRatio(
  returns: readonly number[],
  riskFreeAnnual = 0,
  periodsPerYear = TRADING_DAYS_PER_YEAR,
): number | null {
  if (returns.length < 2) return null;
  const rfPeriodic = Math.pow(1 + riskFreeAnnual, 1 / periodsPerYear) - 1;
  const excess = returns.map((r) => r - rfPeriodic);
  const sd = stdev(excess, 1);
  if (sd === 0) return null;
  return (mean(excess) / sd) * Math.sqrt(periodsPerYear);
}

/**
 * Annualised Sortino ratio.
 *
 * Downside deviation divides the sum of squared shortfalls by the TOTAL number of
 * observations, not by the count of negative ones. Dividing by the negative count
 * is a common implementation error that inflates the ratio.
 */
export function sortinoRatio(
  returns: readonly number[],
  targetAnnual = 0,
  periodsPerYear = TRADING_DAYS_PER_YEAR,
): number | null {
  if (returns.length < 2) return null;
  const targetPeriodic = Math.pow(1 + targetAnnual, 1 / periodsPerYear) - 1;
  let squaredShortfall = 0;
  for (const r of returns) {
    const shortfall = Math.min(0, r - targetPeriodic);
    squaredShortfall += shortfall * shortfall;
  }
  const downside = Math.sqrt(squaredShortfall / returns.length);
  if (downside === 0) return null;
  const excess = mean(returns.map((r) => r - targetPeriodic));
  return (excess / downside) * Math.sqrt(periodsPerYear);
}

/** Annualised standard deviation of periodic returns, as a fraction. */
export function annualisedVolatility(
  returns: readonly number[],
  periodsPerYear = TRADING_DAYS_PER_YEAR,
): number | null {
  if (returns.length < 2) return null;
  return stdev(returns, 1) * Math.sqrt(periodsPerYear);
}

/** Standard normal CDF via the Abramowitz & Stegun 7.1.26 erf approximation. */
function normalCdf(x: number): number {
  const sign = x < 0 ? -1 : 1;
  const z = Math.abs(x) / Math.SQRT2;
  const t = 1 / (1 + 0.3275911 * z);
  const y =
    1 -
    ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) *
      t *
      Math.exp(-z * z);
  return 0.5 * (1 + sign * y);
}

/**
 * Is the measured edge distinguishable from zero?
 *
 * Uses a one-sample t-test on the R multiples with a normal approximation for the
 * p-value, which is close enough above ~30 trades and conservative below it — and
 * below it the verdict is "insufficient-sample" regardless.
 */
export function significanceOf(rMultiples: readonly number[]): Significance {
  const n = rMultiples.length;
  if (n < 2) {
    return {
      trades: n,
      tStatistic: null,
      pValue: null,
      tradesNeeded: null,
      verdict: "insufficient-sample",
    };
  }

  const m = mean(rMultiples);
  const sd = stdev(rMultiples, 1);

  // Every trade returning the same R leaves no spread to test against. It does not
  // happen with real fills, but it must not be reported as evidence either.
  const degenerate = sd === 0;
  const t = degenerate ? null : m / (sd / Math.sqrt(n));
  const pValue = t === null ? null : 2 * (1 - normalCdf(Math.abs(t)));
  // n such that |m| / (sd / sqrt(n)) = 1.96.
  const tradesNeeded = degenerate || m === 0 ? null : Math.ceil(Math.pow((1.96 * sd) / m, 2));

  // Sample size is checked first and on its own: a small sample cannot be
  // significant no matter how clean the numbers look.
  let verdict: Significance["verdict"] = "insufficient-sample";
  if (n >= MIN_TRADES_FOR_INFERENCE) {
    verdict = pValue !== null && pValue < 0.05 ? "significant" : "suggestive";
  }

  return { trades: n, tStatistic: t, pValue, tradesNeeded, verdict };
}

/** Full report over an equity curve and the trades that produced it. */
export function performanceReport(
  curve: readonly EquityPoint[],
  trades: readonly ClosedTrade[],
  riskFreeAnnual = 0,
): PerformanceReport {
  if (curve.length === 0) throw new Error("performanceReport: empty equity curve");

  const start = (curve[0] as EquityPoint).equity;
  const end = (curve[curve.length - 1] as EquityPoint).equity;
  const returns = curve.length > 1 ? periodicReturns(curve) : [];
  const dd = maxDrawdown(curve);
  const annual = cagr(curve);

  const wins = trades.filter((t) => t.pnl > 0);
  const losses = trades.filter((t) => t.pnl < 0);
  const grossProfit = wins.reduce((acc, t) => acc + t.pnl, 0);
  const grossLoss = Math.abs(losses.reduce((acc, t) => acc + t.pnl, 0));
  const rs = trades.map((t) => t.r);

  const averageWinR = wins.length > 0 ? mean(wins.map((t) => t.r)) : null;
  const averageLossR = losses.length > 0 ? mean(losses.map((t) => t.r)) : null;

  return {
    startEquity: start,
    endEquity: end,
    totalReturnPct: (end / start - 1) * 100,
    cagrPct: annual === null ? null : annual * 100,
    annualisedVolatilityPct: (() => {
      const v = annualisedVolatility(returns);
      return v === null ? null : v * 100;
    })(),
    sharpe: sharpeRatio(returns, riskFreeAnnual),
    sortino: sortinoRatio(returns),
    calmar: annual === null || dd.maxDrawdown === 0 ? null : annual / dd.maxDrawdown,
    drawdown: dd,
    trades: trades.length,
    winRatePct: trades.length === 0 ? null : (wins.length / trades.length) * 100,
    profitFactor: grossLoss === 0 ? null : grossProfit / grossLoss,
    expectancyR: rs.length === 0 ? null : mean(rs),
    averageWinR,
    averageLossR,
    payoffRatio:
      averageWinR === null || averageLossR === null || averageLossR === 0
        ? null
        : Math.abs(averageWinR / averageLossR),
    averageHoldingDays:
      trades.length === 0
        ? null
        : mean(trades.map((t) => (t.exitTime - t.entryTime) / MS_PER_DAY)),
    significance: significanceOf(rs),
  };
}
