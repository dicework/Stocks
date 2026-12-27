/**
 * Hard filters: the pass/fail gate in front of all scoring.
 *
 * These fail CLOSED. A missing growth estimate is a failed gate, not a passed one.
 * Silently treating absent data as acceptable is how a screen ends up full of names
 * it was never meant to include.
 *
 * The gates come in two halves so the pipeline can reject on fundamentals before it
 * spends a price-history request on a symbol.
 */

import type { HardFilterConfig } from "../config.ts";
import type { Fundamentals } from "../data/types.ts";
import { type BrokerIndex, brokerSymbolFor } from "./broker.ts";
import type { TechnicalSnapshot } from "./technical.ts";

export interface Gate {
  name: string;
  /** Plain-language statement of the requirement, for the "why" panel. */
  label: string;
  passed: boolean;
  /** What was actually measured. */
  detail: string;
}

export interface FilterResult {
  passed: boolean;
  gates: Gate[];
  /** Labels of the gates that failed, in order. Empty when `passed` is true. */
  failures: string[];
}

const MS_PER_DAY = 86_400_000;

const pct = (v: number): string => `${v.toFixed(1)}%`;
const money = (v: number): string =>
  v >= 1e9 ? `$${(v / 1e9).toFixed(1)}B` : `$${(v / 1e6).toFixed(0)}M`;
const shares = (v: number): string => `${(v / 1e6).toFixed(1)}M`;

function numericGate(
  name: string,
  label: string,
  value: number | null,
  minimum: number,
  format: (v: number) => string,
): Gate {
  if (value === null) {
    return { name, label, passed: false, detail: "not reported by the data provider" };
  }
  return {
    name,
    label,
    passed: value >= minimum,
    detail: `${format(value)} (needs ${format(minimum)})`,
  };
}

export function summarizeGates(gates: Gate[]): FilterResult {
  const failures = gates.filter((g) => !g.passed).map((g) => g.label);
  return { passed: failures.length === 0, gates, failures };
}

/** A stock the connected broker does not list cannot be bought there, so it is never a buy. */
export function brokerGate(fundamentals: Fundamentals, broker: BrokerIndex): Gate {
  const symbol = brokerSymbolFor(fundamentals, broker);
  return {
    name: "broker",
    label: "Offered by your broker",
    passed: symbol !== null,
    detail: symbol === null ? `not offered at ${broker.server}` : `as ${symbol.name} at ${broker.server}`,
  };
}

/** Gates decidable from the fundamentals snapshot alone. */
export function fundamentalGates(
  fundamentals: Fundamentals,
  config: HardFilterConfig,
  now: number = Date.now(),
): Gate[] {
  const fy = fundamentals.fiscalYearReported;
  const fyNote = fy === null ? "" : ` (this year's estimate vs FY${fy})`;

  const gates: Gate[] = [
    numericGate("price", "Price above the penny-stock range", fundamentals.price, config.minPrice, (v) => `$${v.toFixed(2)}`),
    numericGate("avgVolume", "Enough shares trade daily", fundamentals.avgVolume, config.minAvgVolume, shares),
    numericGate("marketCap", "Company is large enough", fundamentals.marketCap, config.minMarketCap, money),
  ];

  const growth: Array<[string, string, number | null, number | null]> = [
    ["epsGrowthFwd", `Earnings expected to grow this year${fyNote}`, fundamentals.epsGrowthFwdPct, config.minEpsGrowthFwdPct],
    ["salesGrowthFwd", `Sales expected to grow this year${fyNote}`, fundamentals.salesGrowthFwdPct, config.minSalesGrowthFwdPct],
    ["epsGrowthNext5Y", "Earnings expected to grow long term", fundamentals.epsGrowthNext5YPct, config.minEpsGrowthNext5YPct],
    ["salesGrowthNext5Y", "Sales expected to grow long term", fundamentals.salesGrowthNext5YPct, config.minSalesGrowthNext5YPct],
  ];
  for (const [name, label, value, minimum] of growth) {
    // A null threshold means the rule is switched off, not that it passes.
    if (minimum === null) continue;
    gates.push(numericGate(name, label, value, minimum, pct));
  }

  gates.push(earningsGate(fundamentals, config, now));
  return gates;
}

/** Gates that need computed price history. */
export function technicalGates(technical: TechnicalSnapshot, config: HardFilterConfig): Gate[] {
  const byPeriod = new Map<number, number>([
    [technical.smaPeriods.fast, technical.smaFast],
    [technical.smaPeriods.mid, technical.smaMid],
    [technical.smaPeriods.slow, technical.smaSlow],
  ]);

  const gates: Gate[] = config.requireAboveSma.map((period) => {
    const label = `Price above its ${period}-day average`;
    const level = byPeriod.get(period);
    if (level === undefined) {
      return {
        name: `aboveSma${period}`,
        label,
        passed: false,
        detail: `the ${period}-day average is not one of the configured periods`,
      };
    }
    return {
      name: `aboveSma${period}`,
      label,
      passed: technical.close > level,
      detail: `$${technical.close.toFixed(2)} vs $${level.toFixed(2)}`,
    };
  });

  gates.push({
    name: "dollarVolume",
    label: "Position can be entered and exited",
    passed: technical.avgDollarVolume >= config.minAvgDollarVolume,
    detail: `${money(technical.avgDollarVolume)} traded daily (needs ${money(config.minAvgDollarVolume)})`,
  });
  return gates;
}

export function evaluateHardFilters(
  fundamentals: Fundamentals,
  technical: TechnicalSnapshot,
  config: HardFilterConfig,
  now: number = Date.now(),
): FilterResult {
  return summarizeGates([...fundamentalGates(fundamentals, config, now), ...technicalGates(technical, config)]);
}

function earningsGate(fundamentals: Fundamentals, config: HardFilterConfig, now: number): Gate {
  const label = "No earnings report imminent";
  if (fundamentals.earningsDate === null) {
    // Unknown earnings dates are tolerated rather than fatal: many providers omit
    // them, and rejecting every such name would empty the screen. The decision
    // layer flags the uncertainty instead.
    return { name: "earnings", label, passed: true, detail: "earnings date unknown" };
  }
  const days = (fundamentals.earningsDate - now) / MS_PER_DAY;
  if (days < 0) {
    return { name: "earnings", label, passed: true, detail: "last report already out" };
  }
  return {
    name: "earnings",
    label,
    passed: days >= config.minDaysToEarnings,
    detail: `${days.toFixed(0)} days away (needs ${config.minDaysToEarnings}+)`,
  };
}

/** Whole days until the next earnings report, or null if unknown or already past. */
export function daysToEarnings(fundamentals: Fundamentals, now: number): number | null {
  if (fundamentals.earningsDate === null) return null;
  const days = (fundamentals.earningsDate - now) / MS_PER_DAY;
  return days < 0 ? null : Math.floor(days);
}
