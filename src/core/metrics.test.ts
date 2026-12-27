import { describe, it } from "node:test";

import {
  annualisedVolatility,
  cagr,
  type ClosedTrade,
  type EquityPoint,
  maxDrawdown,
  performanceReport,
  sharpeRatio,
  significanceOf,
  sortinoRatio,
  TRADING_DAYS_PER_YEAR,
} from "./metrics.ts";
import { closeTo, equal, greaterThan, isNull, lessThan, throwsMatching } from "./testing.ts";

const DAY = 86_400_000;
const T0 = Date.UTC(2024, 0, 1);

function curveOf(values: number[]): EquityPoint[] {
  return values.map((equity, i) => ({ time: T0 + i * DAY, equity }));
}

function trade(pnl: number, r: number): ClosedTrade {
  return {
    symbol: "TEST",
    entryTime: T0,
    exitTime: T0 + 5 * DAY,
    entry: 100,
    exit: 100 + pnl,
    stop: 95,
    shares: 1,
    side: "long",
    pnl,
    r,
    exitReason: "target",
  };
}

describe("maxDrawdown", () => {
  it("measures the worst peak-to-trough decline", () => {
    const dd = maxDrawdown(curveOf([100, 120, 90, 110, 130]));
    closeTo(dd.maxDrawdown, 0.25, 12);
    equal(dd.peakTime, T0 + 1 * DAY);
    equal(dd.troughTime, T0 + 2 * DAY);
    closeTo(dd.drawdownDays, 1, 12);
    closeTo(dd.recoveryDays, 3, 12);
  });

  it("reports no recovery when the curve never regains the peak", () => {
    const dd = maxDrawdown(curveOf([100, 120, 90, 100]));
    closeTo(dd.maxDrawdown, 0.25, 12);
    isNull(dd.recoveryDays);
  });

  it("is zero for a monotonically rising curve", () => {
    equal(maxDrawdown(curveOf([100, 101, 102])).maxDrawdown, 0);
  });

  it("keeps the correct peak when a deeper drawdown follows a shallower one", () => {
    // 100 -> 90 is -10%; the later 120 -> 60 is -50% and must win.
    const dd = maxDrawdown(curveOf([100, 90, 120, 60, 80]));
    closeTo(dd.maxDrawdown, 0.5, 12);
    equal(dd.peakTime, T0 + 2 * DAY);
  });
});

describe("cagr", () => {
  it("is 100% when equity doubles in exactly one year", () => {
    closeTo(
      cagr([
        { time: T0, equity: 100 },
        { time: T0 + 365.25 * DAY, equity: 200 },
      ]),
      1,
      10,
    );
  });

  it("compounds correctly over two years", () => {
    closeTo(
      cagr([
        { time: T0, equity: 100 },
        { time: T0 + 2 * 365.25 * DAY, equity: 400 },
      ]),
      1,
      10,
    );
  });

  it("refuses to annualise a window shorter than a week", () => {
    isNull(cagr(curveOf([100, 110, 120])));
  });
});

describe("sharpeRatio", () => {
  it("matches the definition on a known series", () => {
    const returns = [0.01, -0.005, 0.02, 0, 0.015];
    // mean 0.008; deviations 0.002, -0.013, 0.012, -0.008, 0.007
    // -> sum of squares 0.00043 -> sample variance 0.0001075.
    const expected = (0.008 / Math.sqrt(0.0001075)) * Math.sqrt(TRADING_DAYS_PER_YEAR);
    closeTo(sharpeRatio(returns), expected, 10);
  });

  it("is reduced by a positive risk-free rate", () => {
    const returns = [0.01, -0.005, 0.02, 0, 0.015];
    lessThan(sharpeRatio(returns, 0.05), sharpeRatio(returns, 0) as number);
  });

  it("returns null when returns never vary", () => {
    isNull(sharpeRatio([0.01, 0.01, 0.01]));
  });
});

describe("sortinoRatio", () => {
  it("divides squared shortfalls by the total count, not the negative count", () => {
    // Correct downside deviation: sqrt(0.0001 / 4) = 0.005, giving -0.5 * sqrt(252).
    // Dividing by the single negative observation would give -0.25 * sqrt(252).
    closeTo(sortinoRatio([0, 0, 0, -0.01]), -0.5 * Math.sqrt(TRADING_DAYS_PER_YEAR), 10);
    closeTo(sortinoRatio([0, 0, 0, -0.01]), -7.937253933, 6);
  });

  it("returns null when nothing falls below the target", () => {
    isNull(sortinoRatio([0.01, 0.02, 0.005]));
  });
});

describe("annualisedVolatility", () => {
  it("scales the sample standard deviation by sqrt(252)", () => {
    // Sample sd of +/-0.01 around a mean of 0 over four observations is 0.01*sqrt(4/3).
    const expected = 0.01 * Math.sqrt(4 / 3) * Math.sqrt(TRADING_DAYS_PER_YEAR);
    closeTo(annualisedVolatility([0.01, -0.01, 0.01, -0.01]), expected, 12);
  });
});

describe("significanceOf", () => {
  it("calls a small sample insufficient however good it looks", () => {
    equal(significanceOf(new Array(10).fill(2)).verdict, "insufficient-sample");
  });

  it("finds a consistent edge over a large sample significant", () => {
    // 40 trades alternating +2R and -1R: mean +0.5R against a modest spread.
    const result = significanceOf(Array.from({ length: 40 }, (_, i) => (i % 2 === 0 ? 2 : -1)));
    equal(result.trades, 40);
    greaterThan(result.tStatistic, 2);
    lessThan(result.pValue, 0.05);
    equal(result.verdict, "significant");
  });

  it("calls a large but noisy sample suggestive rather than significant", () => {
    // Alternating +5R / -4.9R: barely positive mean against a huge spread.
    const result = significanceOf(Array.from({ length: 40 }, (_, i) => (i % 2 === 0 ? 5 : -4.9)));
    equal(result.verdict, "suggestive");
    greaterThan(result.tradesNeeded, 40);
  });

  it("estimates how many trades the observed edge would need", () => {
    // sd 1.5811, mean 0.5 -> n = (1.96 * 1.5811 / 0.5)^2 = 38.4 -> 39.
    equal(significanceOf(Array.from({ length: 10 }, (_, i) => (i % 2 === 0 ? 2 : -1))).tradesNeeded, 39);
  });
});

describe("performanceReport", () => {
  const curve = curveOf([10_000, 10_200, 10_100, 10_450, 10_400, 10_800]);
  const trades: ClosedTrade[] = [
    trade(200, 2),
    trade(-100, -1),
    trade(350, 3.5),
    trade(-50, -0.5),
    trade(400, 4),
  ];

  it("reports total return from the curve endpoints", () => {
    const report = performanceReport(curve, trades);
    equal(report.startEquity, 10_000);
    equal(report.endEquity, 10_800);
    closeTo(report.totalReturnPct, 8, 12);
  });

  it("counts wins and losses", () => {
    const report = performanceReport(curve, trades);
    equal(report.trades, 5);
    closeTo(report.winRatePct, 60, 12);
    // Gross profit 950 against gross loss 150.
    closeTo(report.profitFactor, 950 / 150, 12);
  });

  it("averages R multiples into expectancy and payoff", () => {
    const report = performanceReport(curve, trades);
    closeTo(report.expectancyR, (2 - 1 + 3.5 - 0.5 + 4) / 5, 12);
    closeTo(report.averageWinR, (2 + 3.5 + 4) / 3, 12);
    closeTo(report.averageLossR, -0.75, 12);
    closeTo(report.payoffRatio, (2 + 3.5 + 4) / 3 / 0.75, 10);
  });

  it("flags the sample as too small to trust", () => {
    equal(performanceReport(curve, trades).significance.verdict, "insufficient-sample");
  });

  it("returns null profit factor when nothing lost money", () => {
    isNull(performanceReport(curve, [trade(200, 2), trade(100, 1)]).profitFactor);
  });

  it("rejects an empty curve rather than reporting zeros", () => {
    throwsMatching(() => performanceReport([], []), /empty equity curve/);
  });
});
