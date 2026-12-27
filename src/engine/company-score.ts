/**
 * The Trends tab's company score: is this a growing, financially sound company at a
 * price that is not already far ahead of it?
 *
 * Everything is measured from reported figures and completed daily bars. Two parts
 * need reading rather than arithmetic, and come only from a Claude review the owner
 * asked for: insider and fund activity, and bad news.
 *
 * A part that cannot be measured earns nothing and is counted as "not checked", so a
 * gap in the data can only lower a score. The weights and the breakpoints below are a
 * starting point set by judgement, not fitted to past prices.
 */

import type { TrendsConfig, TrendWeights } from "../config.ts";
import { atr, averageDollarVolume, type Bar, sma, valueAt } from "../core/indicators.ts";
import { clamp, normalize } from "../core/math.ts";
import type { CompanyFacts } from "../data/types.ts";
import type { InsiderActivity } from "./trend-review.ts";

// --------------------------------------------------------------------------
// Prices
// --------------------------------------------------------------------------

/** Sessions in about six and three months, the windows strength is measured over. */
export const LONG_WINDOW = 126;
export const SHORT_WINDOW = 63;
const SMA_MID = 50;
const SMA_LONG = 200;
const YEAR = 252;

export interface PriceFacts {
  /** Time of the last completed bar. */
  time: number;
  close: number;
  /** Completed daily bars available; a young company has few. */
  bars: number;
  sma50: number | null;
  sma200: number | null;
  aboveSma200Pct: number | null;
  atr: number | null;
  /** Average dollars traded per day over 20 sessions. */
  avgDollarVolume: number | null;
  /** Distance from the highest price of the last year, or since listing; zero or negative. */
  fromHighPct: number;
  /** Return minus the market's over the same sessions, in percentage points; null without enough history. */
  excessLongPct: number | null;
  excessShortPct: number | null;
}

/** The return over the last `window` sessions minus the market's between the same two days. */
function excessReturn(bars: readonly Bar[], market: ReadonlyMap<number, number>, window: number): number | null {
  const last = bars[bars.length - 1];
  const first = bars[bars.length - 1 - window];
  if (last === undefined || first === undefined || !(first.close > 0)) return null;
  const marketLast = market.get(last.time);
  const marketFirst = market.get(first.time);
  if (marketLast === undefined || marketFirst === undefined) return null;
  return (last.close / first.close - marketLast / marketFirst) * 100;
}

/** Null when there are no bars, or the last one is not from the market's last session: a stale price decides nothing. */
export function priceFacts(bars: readonly Bar[], market: readonly Bar[]): PriceFacts | null {
  const last = bars[bars.length - 1];
  const marketLast = market[market.length - 1];
  if (last === undefined || marketLast === undefined || last.time !== marketLast.time) return null;
  const closes = bars.map((b) => b.close);
  const at = bars.length - 1;
  const marketCloses = new Map(market.map((b) => [b.time, b.close]));
  const sma200 = valueAt(sma(closes, SMA_LONG), at);
  const high = Math.max(...bars.slice(-YEAR).map((b) => b.high));
  return {
    time: last.time,
    close: last.close,
    bars: bars.length,
    sma50: valueAt(sma(closes, SMA_MID), at),
    sma200,
    aboveSma200Pct: sma200 === null ? null : (last.close / sma200 - 1) * 100,
    atr: valueAt(atr(bars), at),
    avgDollarVolume: valueAt(averageDollarVolume(bars), at),
    fromHighPct: (last.close / high - 1) * 100,
    excessLongPct: excessReturn(bars, marketCloses, LONG_WINDOW),
    excessShortPct: excessReturn(bars, marketCloses, SHORT_WINDOW),
  };
}

// --------------------------------------------------------------------------
// Score
// --------------------------------------------------------------------------

export type PartId = keyof TrendWeights;

export interface ScorePart {
  id: PartId;
  label: string;
  /** The most this part can give. */
  max: number;
  points: number;
  /** Points of this part that could not be judged; they count as zero. */
  unchecked: number;
  detail: string;
}

export interface CompanyScore {
  total: number;
  unchecked: number;
  /** The unchecked points a Claude review could still add; missing figures are not among them. */
  claudeCanAdd: number;
  parts: ScorePart[];
}

/** What a Claude review adds to the score; null while there is none that still counts. */
export interface ReviewSignals {
  insiders: InsiderActivity;
  /** Claude argues against the company, or found a serious problem. */
  againstIt: boolean;
}

export interface ScoreInput {
  facts: CompanyFacts;
  price: PriceFacts | null;
  /** Median strength against the market of the company's theme, over the same two windows. */
  themeExcess: { longPct: number | null; shortPct: number | null };
  review: ReviewSignals | null;
}

/** One measured piece of a part: its share of the part, and how well it did from 0 to 1. Null: not measurable. */
interface Item {
  /** Only a Claude review can fill this in. */
  forClaude?: boolean;
  share: number;
  value: number | null;
  text: string;
}

const pct = (x: number): string => `${x < 0 ? "−" : ""}${Math.abs(x).toFixed(0)}%`;
const signed = (x: number): string => `${x > 0 ? "+" : ""}${pct(x)}`;
const points = (x: number): string => `${Math.abs(x).toFixed(0)} points`;

/** Yearly sales big enough for a growth rate to mean something; null when sales are unknown. */
export function hasRealSales(facts: CompanyFacts, config: TrendsConfig): boolean | null {
  return facts.revenueTtm === null ? null : facts.revenueTtm >= config.minRevenueTtm;
}

/** How large a change in yearly growth, in points, counts as fully speeding up or slowing down. */
const speedBand = (before: number): number => Math.max(10, Math.abs(before) * 0.25);

function growthItems(f: CompanyFacts, config: TrendsConfig): Item[] {
  const real = hasRealSales(f, config);
  if (real === null) return [{ share: 1, value: null, text: "Yearly sales are not reported" }];
  if (!real) {
    return [{ share: 1, value: 0, text: `Sales of $${((f.revenueTtm ?? 0) / 1e6).toFixed(0)}M a year are too small for a growth rate to mean much` }];
  }
  const now = f.salesGrowthQuarterPct;
  const before = f.salesGrowthPriorQuarterPct;
  return [
    { share: 0.6, value: now === null ? null : normalize(now, 0, 60), text: now === null ? "Sales growth unknown" : `Sales ${signed(now)} on a year ago` },
    {
      share: 0.4,
      // Ten points either way is a real change for most; at very high growth it is noise, so the band widens.
      value: now === null || before === null ? null : normalize(now - before, -speedBand(before), speedBand(before)),
      text:
        now === null || before === null
          ? "too little history to see whether growth is speeding up"
          : Math.abs(now - before) < 1
            ? "growing as fast as the quarter before"
            : `growth ${now > before ? "sped up" : "slowed"} by ${points(now - before)} in a quarter`,
    },
  ];
}

function financeItems(f: CompanyFacts): Item[] {
  const flow = f.freeCashFlowTtm;
  let cash: Item = { share: 0.4, value: null, text: "Cash flow unknown" };
  if (flow !== null && flow > 0 && f.netDebt !== null) {
    const years = Math.max(0, f.netDebt) / flow;
    cash = {
      share: 0.4,
      value: normalize(years, 8, 3),
      text: f.netDebt <= 0 ? "Makes cash, and has more cash than debt" : `Makes cash; its net debt is ${years.toFixed(1)} years of it`,
    };
  } else if (flow !== null && flow <= 0 && f.cash !== null) {
    const years = flow === 0 ? Number.POSITIVE_INFINITY : f.cash / -flow;
    cash = {
      share: 0.4,
      value: normalize(years, 1, 4),
      text: Number.isFinite(years) ? `Burns cash; what it has lasts about ${years.toFixed(1)} years` : "Neither makes nor burns cash",
    };
  }
  const gross = f.grossMarginPct;
  const operating = f.operatingMarginPct;
  return [
    cash,
    { share: 0.3, value: gross === null ? null : normalize(gross, 15, 60), text: gross === null ? "gross margin unknown" : `gross margin ${pct(gross)}` },
    { share: 0.3, value: operating === null ? null : normalize(operating, -20, 25), text: operating === null ? "operating margin unknown" : `operating margin ${pct(operating)}` },
  ];
}

/** Growth beyond this is not taken as lasting when judging a price. */
const MAX_GROWTH_FOR_PRICE = 100;

/**
 * What the price asks for, compared with growth: the company's value in years of gross
 * profit, for every 10% of sales growth. Gross profit rather than sales, so a builder
 * with thin margins and a software maker are compared fairly. 1 or less earns
 * everything, 8 or more nothing, evenly on a ratio scale. Null when it cannot be measured.
 */
export function priceForGrowth(f: CompanyFacts): number | null {
  const growth = f.salesGrowthTtmPct ?? f.salesGrowthQuarterPct;
  if (f.enterpriseValue === null || f.enterpriseValue <= 0 || f.revenueTtm === null || f.grossMarginPct === null || growth === null) return null;
  const grossProfit = f.revenueTtm * (f.grossMarginPct / 100);
  if (grossProfit <= 0 || growth <= 0) return Number.POSITIVE_INFINITY;
  return f.enterpriseValue / grossProfit / (Math.min(growth, MAX_GROWTH_FOR_PRICE) / 10);
}

function valueItems(f: CompanyFacts, config: TrendsConfig): Item[] {
  const real = hasRealSales(f, config);
  if (real === false) return [{ share: 1, value: 0, text: "Too few sales to justify any price by numbers" }];
  const ratio = priceForGrowth(f);
  if (real === null || ratio === null) return [{ share: 1, value: null, text: "Price cannot be compared with growth: a figure is missing" }];
  if (!Number.isFinite(ratio)) return [{ share: 1, value: 0, text: "No growth or no gross profit to set against its price" }];
  const value = 1 - clamp(Math.log(ratio) / Math.log(8), 0, 1);
  const word = value >= 0.75 ? "Cheap" : value >= 0.4 ? "Fair" : value > 0 ? "Expensive" : "Very expensive";
  const multiple = (f.enterpriseValue as number) / ((f.revenueTtm as number) * ((f.grossMarginPct as number) / 100));
  return [{ share: 1, value, text: `${word} for its growth: valued at ${multiple.toFixed(0)}× yearly gross profit` }];
}

function strengthItems(price: PriceFacts | null, theme: ScoreInput["themeExcess"]): Item[] {
  if (price === null) return [{ share: 1, value: null, text: "No price for the latest session" }];
  // Six months where the history allows it, else three.
  const long = price.excessLongPct !== null;
  const own = price.excessLongPct ?? price.excessShortPct;
  const group = long ? theme.longPct : theme.shortPct;
  const span = long ? "6" : "3";
  if (own === null) return [{ share: 1, value: null, text: "Listed too recently to measure its strength" }];
  const vs = (x: number, name: string): string => (Math.abs(x) < 0.5 ? `level with ${name}` : `${points(x)} ${x > 0 ? "ahead of" : "behind"} ${name}`);
  return [
    { share: 0.5, value: normalize(own, -10, 30), text: `Over ${span} months ${vs(own, "the market")}` },
    { share: 0.5, value: group === null ? null : normalize(own - group, -10, 20), text: group === null ? "no theme to compare with" : vs(own - group, "its theme") },
  ];
}

const INSIDER_VALUE: Record<InsiderActivity, { value: number | null; text: string }> = {
  net_buying: { value: 1, text: "Insiders or big funds have been buying" },
  mixed_or_routine: { value: 0.5, text: "Only mixed or routine trades by insiders and big funds" },
  heavy_selling: { value: 0, text: "Insiders or big funds have been selling heavily" },
  not_found: { value: null, text: "Claude found no source on insider or fund trades" },
};

function insiderItems(review: ReviewSignals | null): Item[] {
  if (review === null) return [{ share: 1, value: null, text: "Not checked: ask Claude to look it up", forClaude: true }];
  return [{ share: 1, ...INSIDER_VALUE[review.insiders] }];
}

function riskItems(f: CompanyFacts, review: ReviewSignals | null): Item[] {
  const shares = f.shareCountGrowthPct;
  return [
    {
      share: 0.5,
      value: shares === null ? null : normalize(shares, 10, 1),
      text:
        shares === null ? "Share count unknown" : shares < 0.5 ? "Share count steady or shrinking" : `Share count grew ${shares.toFixed(shares < 10 ? 1 : 0)}% in the last year or quarter, which dilutes owners`,
    },
    {
      share: 0.5,
      value: review === null ? null : review.againstIt ? 0 : 1,
      text: review === null ? "news not checked: ask Claude" : review.againstIt ? "Claude's review found a reason to stay away" : "Claude's review found no serious problem",
      forClaude: review === null,
    },
  ];
}

const LABELS: Record<PartId, string> = {
  growth: "Sales growth",
  finances: "Cash, debt and margins",
  value: "Price for its growth",
  strength: "Strength",
  insiders: "Insiders and funds",
  risk: "New shares and news",
};

export function scoreCompany(input: ScoreInput, config: TrendsConfig): CompanyScore {
  const { facts, price, themeExcess, review } = input;
  const items: Record<PartId, Item[]> = {
    growth: growthItems(facts, config),
    finances: financeItems(facts),
    value: valueItems(facts, config),
    strength: strengthItems(price, themeExcess),
    insiders: insiderItems(review),
    risk: riskItems(facts, review),
  };
  const parts = (Object.keys(items) as PartId[]).map((id): ScorePart => {
    const max = config.weights[id] * 100;
    const sum = (pick: (item: Item) => number): number => items[id].reduce((acc, item) => acc + item.share * max * pick(item), 0);
    return {
      id,
      label: LABELS[id],
      max,
      points: sum((i) => i.value ?? 0),
      unchecked: sum((i) => (i.value === null ? 1 : 0)),
      detail: items[id].map((i) => i.text).join("; "),
    };
  });
  return {
    total: parts.reduce((acc, p) => acc + p.points, 0),
    unchecked: parts.reduce((acc, p) => acc + p.unchecked, 0),
    claudeCanAdd: (Object.keys(items) as PartId[]).reduce(
      (acc, id) => acc + items[id].reduce((sum, i) => sum + (i.forClaude === true ? i.share * config.weights[id] * 100 : 0), 0),
      0,
    ),
    parts,
  };
}
