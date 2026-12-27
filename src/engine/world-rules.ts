/**
 * Eight rules of how the world works: when a price everybody pays moves a lot, which
 * companies usually do better or worse than the market.
 *
 * Common sense proposed 23 of them; only those that held on real prices are here
 * (`npm run world` measures them again). They describe what goes together, not what
 * comes next: by the following month the share prices had already reacted. So they are
 * background for the reader and never change a score, a label or a plan.
 */

import type { TrendsConfig } from "../config.ts";
import type { ClosePoint } from "../data/types.ts";

export type DriverId = "oil" | "gas" | "copper" | "gold" | "dollar" | "rates";
export type Direction = "up" | "down";

export interface Driver {
  id: DriverId;
  name: string;
  symbol: string;
  /** Interest rates change by percentage points; everything else by percent. */
  unit: "percent" | "points";
}

export const DRIVERS: readonly Driver[] = [
  { id: "oil", name: "Oil", symbol: "TVC:UKOIL", unit: "percent" },
  { id: "gas", name: "Natural gas", symbol: "NYMEX:NG1!", unit: "percent" },
  { id: "copper", name: "Copper", symbol: "COMEX:HG1!", unit: "percent" },
  { id: "gold", name: "Gold", symbol: "TVC:GOLD", unit: "percent" },
  { id: "dollar", name: "The US dollar", symbol: "TVC:DXY", unit: "percent" },
  { id: "rates", name: "US interest rates", symbol: "TVC:US10Y", unit: "points" },
];

/** How often a rule held, in percent, and in how many months that was looked at. */
export interface Held {
  pct: number;
  months: number;
}

export interface WorldRule {
  driver: DriverId;
  /** Who feels it, as the end of a sentence. */
  group: string;
  /** What usually happens to them, against the market, when the driver rises; the opposite when it falls. */
  whenUp: "better" | "worse";
  /** Why, in one plain sentence. */
  why: string;
  /** The fund that stood for the group when the rule was measured. */
  fund: string;
  /** Measured 2026-12-27 over years in which the driver moved a lot; see measureRule. */
  held: Record<Direction, Held>;
  /** Who belongs to the group: industries as the data source names them, or tickers where no industry fits. */
  industries?: readonly string[];
  symbols?: readonly string[];
}

const on = (exchange: string, tickers: string): string[] => tickers.split(" ").map((t) => `${exchange}:${t}`);

/** Gas producers share an industry with oil producers, so they are named one by one. */
const GAS_PRODUCERS = [...on("NYSE", "EQT RRC AR CNX CRK"), ...on("NASDAQ", "EXE")];

export const WORLD_RULES: readonly WorldRule[] = [
  { driver: "gold", group: "gold miners", whenUp: "better", why: "They sell gold, while digging it up costs about the same.", fund: "AMEX:GDX", held: { up: { pct: 84, months: 81 }, down: { pct: 100, months: 6 } }, industries: ["Precious Metals"] },
  { driver: "copper", group: "copper miners", whenUp: "better", why: "They sell copper, while digging it up costs about the same.", fund: "AMEX:COPX", held: { up: { pct: 93, months: 45 }, down: { pct: 100, months: 17 } }, symbols: on("NYSE", "FCX SCCO TECK HBM ERO") },
  { driver: "oil", group: "oil producers", whenUp: "better", why: "They sell oil, while pumping it costs about the same.", fund: "AMEX:XLE", held: { up: { pct: 79, months: 86 }, down: { pct: 91, months: 56 } }, industries: ["Integrated Oil", "Oil & Gas Production"] },
  { driver: "gas", group: "natural gas producers", whenUp: "better", why: "They sell gas, while producing it costs about the same.", fund: "AMEX:FCG", held: { up: { pct: 48, months: 63 }, down: { pct: 89, months: 72 } }, symbols: GAS_PRODUCERS },
  { driver: "dollar", group: "companies in emerging markets such as Taiwan and China", whenUp: "worse", why: "Their profits are worth fewer dollars, and debts in dollars weigh more.", fund: "AMEX:EEM", held: { up: { pct: 83, months: 64 }, down: { pct: 80, months: 55 } }, symbols: [...on("NYSE", "TSM"), ...on("NASDAQ", "HSAI PONY WRD")] },
  { driver: "rates", group: "property companies", whenUp: "worse", why: "They borrow a lot, and their rents look less attractive next to safe bonds.", fund: "AMEX:VNQ", held: { up: { pct: 73, months: 80 }, down: { pct: 55, months: 66 } }, industries: ["Real Estate Investment Trusts"] },
  { driver: "rates", group: "electricity and water companies", whenUp: "worse", why: "They borrow a lot, and people own them for dividends that now compete with safe bonds.", fund: "AMEX:XLU", held: { up: { pct: 78, months: 80 }, down: { pct: 74, months: 66 } }, industries: ["Electric Utilities", "Water Utilities"] },
  { driver: "rates", group: "regional banks", whenUp: "better", why: "They earn more on the loans they make.", fund: "AMEX:KRE", held: { up: { pct: 59, months: 74 }, down: { pct: 77, months: 66 } }, industries: ["Regional Banks", "Savings Banks"] },
];

export const driverOf = (id: DriverId): Driver => DRIVERS.find((d) => d.id === id) as Driver;

/** Whether a rule speaks about this company. */
export function touches(rule: WorldRule, company: { providerSymbol: string; industry: string | null }): boolean {
  if (rule.symbols?.includes(company.providerSymbol)) return true;
  if (rule.driver === "oil" && GAS_PRODUCERS.includes(company.providerSymbol)) return false;
  return company.industry !== null && (rule.industries?.includes(company.industry) ?? false);
}

// --------------------------------------------------------------------------
// How far a driver moved
// --------------------------------------------------------------------------

const DAY = 86_400_000;
/** The older price may be missing for a weekend and a holiday, not for longer. */
const MAX_GAP_DAYS = 10;

export interface DriverState {
  id: DriverId;
  /** The session of the newest price, YYYY-MM-DD. */
  date: string;
  value: number;
  /** Percent, or percentage points for interest rates. Null when the older price is unknown. */
  yearChange: number | null;
  monthChange: number | null;
}

const change = (unit: Driver["unit"], from: number, to: number): number => (unit === "points" ? to - from : (to / from - 1) * 100);

/** The same day `months` earlier, or that month's last day when it is shorter. */
export function monthsBefore(date: string, months: number): string {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  const last = new Date(Date.UTC(y, m - months, 0)).getUTCDate();
  return new Date(Date.UTC(y, m - 1 - months, Math.min(d, last))).toISOString().slice(0, 10);
}

/** By the calendar, because oil, currencies and bonds trade on more days than shares. */
export function driverState(driver: Driver, closes: readonly ClosePoint[]): DriverState | null {
  const last = closes[closes.length - 1];
  if (last === undefined) return null;
  const since = (months: number): number | null => {
    const target = monthsBefore(last.date, months);
    const from = closes.findLast((c) => c.date <= target);
    if (from === undefined || Date.parse(target) - Date.parse(from.date) > MAX_GAP_DAYS * DAY) return null;
    return change(driver.unit, from.close, last.close);
  };
  return { id: driver.id, date: last.date, value: last.close, yearChange: since(12), monthChange: since(1) };
}

export function bigMove(driver: Driver, yearChange: number | null, world: TrendsConfig["world"]): Direction | null {
  const limit = driver.unit === "points" ? world.bigRatePoints : driver.id === "dollar" ? world.bigDollarPct : world.bigMovePct;
  if (yearChange === null || Math.abs(yearChange) < limit) return null;
  return yearChange > 0 ? "up" : "down";
}

// --------------------------------------------------------------------------
// What it means now
// --------------------------------------------------------------------------

export interface WorldEffect {
  group: string;
  effect: "helps" | "hurts";
  why: string;
  held: Held;
  /** Companies the tool follows, and ones the owner holds, that belong to the group. */
  followed: string[];
  yours: string[];
}

export interface WorldLine extends DriverState {
  name: string;
  unit: Driver["unit"];
  /** Null when it did not move enough for the rules to say anything. */
  direction: Direction | null;
  effects: WorldEffect[];
  /** What else follows, from official price figures; only for oil. */
  knockOn: string | null;
}

/**
 * US consumer and producer prices since 2000 (FRED: GASREGW, PCU484484, CUSR0000SAC,
 * CPIUFDSL), averaged over the years in which oil rose 20% or more / moved less / fell
 * 20% or more: petrol +30 / +1 / -24%, road transport +8 / +2 / -2%, goods +5 / +1 /
 * -2%, and food six months later +3.8 / +2.6 / +1.5%.
 */
const OIL_KNOCK_ON: Record<Direction, string> = {
  up: "Petrol, road transport and goods in shops usually get dearer too, and food a little, about half a year later.",
  down: "Petrol usually gets much cheaper, and road transport and goods in shops a little.",
};

/** Whether a rule held often enough, over enough months, to say anything in this direction. */
export const reliable = (held: Held, world: TrendsConfig["world"]): boolean => held.pct >= world.minHeldPct && held.months >= world.minMonths;

export interface WorldCompany {
  symbol: string;
  providerSymbol: string;
  industry: string | null;
}

/** Every driver with a known price, the ones that moved a lot first. An effect that is not reliable in this direction is left out. */
export function worldLines(states: readonly DriverState[], followed: readonly WorldCompany[], owned: readonly WorldCompany[], world: TrendsConfig["world"]): WorldLine[] {
  const lines = states.map((s): WorldLine => {
    const driver = driverOf(s.id);
    const direction = bigMove(driver, s.yearChange, world);
    const effects = direction === null ? [] : WORLD_RULES.filter((r) => r.driver === s.id && reliable(r.held[direction], world)).map((r): WorldEffect => {
      const members = (list: readonly WorldCompany[]): string[] => [...new Set(list.filter((c) => touches(r, c)).map((c) => c.symbol))].sort();
      return { group: r.group, effect: (r.whenUp === "better") === (direction === "up") ? "helps" : "hurts", why: r.why, held: r.held[direction], followed: members(followed), yours: members(owned) };
    });
    return { ...s, name: driver.name, unit: driver.unit, direction, effects, knockOn: s.id === "oil" && direction !== null ? OIL_KNOCK_ON[direction] : null };
  });
  return lines.sort((a, b) => Number(b.direction !== null) - Number(a.direction !== null));
}

// --------------------------------------------------------------------------
// Measuring a rule
// --------------------------------------------------------------------------

/** The last close of every finished month, by YYYY-MM. */
export function monthEnds(closes: readonly ClosePoint[], today: string): Map<string, number> {
  const months = new Map<string, number>();
  for (const c of closes) if (c.date.slice(0, 7) < today.slice(0, 7)) months.set(c.date.slice(0, 7), c.close);
  return months;
}

/**
 * How often a group beat or trailed the market as the rule says, over every 12 months
 * in which the driver moved at least `limit`. The 12-month windows overlap, so 100 of
 * them are far fewer than 100 separate cases.
 */
export function measureRule(rule: Pick<WorldRule, "whenUp">, unit: Driver["unit"], limit: number, series: { driver: ReadonlyMap<string, number>; fund: ReadonlyMap<string, number>; market: ReadonlyMap<string, number> }): Record<Direction, Held> {
  const right = { up: 0, down: 0 };
  const months = { up: 0, down: 0 };
  for (const [month, to] of series.driver) {
    const before = `${Number(month.slice(0, 4)) - 1}${month.slice(4)}`;
    const from = series.driver.get(before);
    const [fund0, fund1, market0, market1] = [series.fund.get(before), series.fund.get(month), series.market.get(before), series.market.get(month)];
    if (from === undefined || fund0 === undefined || fund1 === undefined || market0 === undefined || market1 === undefined) continue;
    const moved = change(unit, from, to);
    if (Math.abs(moved) < limit) continue;
    const direction: Direction = moved > 0 ? "up" : "down";
    const ahead = change("percent", fund0, fund1) - change("percent", market0, market1);
    months[direction] += 1;
    if ((rule.whenUp === "better") === (direction === "up") ? ahead > 0 : ahead < 0) right[direction] += 1;
  }
  const held = (d: Direction): Held => ({ pct: months[d] === 0 ? 0 : Math.round((right[d] / months[d]) * 100), months: months[d] });
  return { up: held("up"), down: held("down") };
}
