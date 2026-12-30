/**
 * The ten crypto strategies: five say when to be in Bitcoin, five pick altcoins.
 *
 * Every rule is judged at a day's close (00:00 UTC) and acted on at the next open. The
 * same objects drive today's signals, the paper record and the past-results test, so the
 * page can never show one rule and test another. The offered settings are the ones the
 * strategies were written with; none was chosen because it did well in the past.
 */

import { CoinHistory } from "../core/coin-history.ts";
import type { Series } from "../core/indicators.ts";

export const STRATEGY_IDS = ["btc1", "btc2", "btc3", "btc4", "btc5", "alt1", "alt2", "alt3", "alt4", "alt5"] as const;
export type StrategyId = (typeof STRATEGY_IDS)[number];
export type Settings = Readonly<Record<string, string>>;

export interface Setting {
  key: string;
  label: string;
  options: readonly { value: string; label: string }[];
  /** The value the strategy was written with. */
  standard: string;
}

/** One buy condition for one coin, in words, with the numbers behind it. */
export interface Check {
  label: string;
  ok: boolean;
  detail: string;
}

export interface Entry {
  coin: CoinHistory;
  /** Price at which the position is sold at once, without waiting for the close. */
  stop: number | null;
}

export interface Market {
  bitcoin: CoinHistory;
  /** Every altcoin with candles; which of them may be bought is up to `eligible`. */
  coins: readonly CoinHistory[];
  eligible: (coin: CoinHistory, day: number) => boolean;
}

export interface Rules {
  /** Whether new coins are picked at this day's close; false between the days of a weekly pick. */
  picksOn: (day: number) => boolean;
  /** What to buy after this day's close, best first. */
  entries: (day: number, held: ReadonlySet<CoinHistory>) => Entry[];
  /** Why a held coin is to be sold after this day's close, or null to keep it. */
  exit: (coin: CoinHistory, day: number, held: ReadonlySet<CoinHistory>) => string | null;
  /** Each buy condition for one coin, met or not. */
  checks: (coin: CoinHistory, day: number) => Check[];
}

export interface StrategyDef {
  id: StrategyId;
  group: "bitcoin" | "altcoin";
  name: string;
  /** The name the owner's trader gave it, in trading terms. */
  traderName: string;
  idea: string;
  settings: readonly Setting[];
  describe: (s: Settings) => { buy: string[]; sell: string[] };
  build: (s: Settings, market: Market) => Rules;
}

// ------------------------------------------------------------- helpers

export const priceText = (x: number): string =>
  x >= 1000 ? `$${Math.round(x).toLocaleString("en-US")}` : x >= 1 ? `$${x.toFixed(2)}` : `$${x.toPrecision(3)}`;
const signed = (fraction: number, unit = "%"): string => `${fraction >= 0 ? "+" : "−"}${Math.abs(fraction * 100).toFixed(1)}${unit}`;
const above = (a: number | null, b: number | null): boolean => a !== null && b !== null && a > b;
const read = (series: Series, i: number): number | null => (i < 0 ? null : (series[i] ?? null));
const versus = (a: number | null, b: number | null): string => (a === null || b === null ? "not enough history yet" : `${priceText(a)} against ${priceText(b)}`);
const pairOf = (value: string): [number, number] => {
  const [a, b] = value.split("/").map(Number);
  return [a as number, b as number];
};
const choices = (values: readonly (string | number)[], label: (v: string) => string = (v) => v): Setting["options"] => values.map((v) => ({ value: String(v), label: label(String(v)) }));

interface Condition {
  label: string;
  ok: (coin: CoinHistory, i: number, day: number) => boolean;
  detail: (coin: CoinHistory, i: number, day: number) => string;
}

function runChecks(conditions: readonly Condition[], coin: CoinHistory, day: number): Check[] {
  const i = coin.at(day);
  if (i < 0) return conditions.map((c) => ({ label: c.label, ok: false, detail: "no price for this day" }));
  return conditions.map((c) => ({ label: c.label, ok: c.ok(coin, i, day), detail: c.detail(coin, i, day) }));
}

/** Rules that are either in Bitcoin or in cash. `inside[i]` is the state after candle i's close. */
function bitcoinRules(market: Market, inside: readonly boolean[], leave: string, conditions: readonly Condition[]): Rules {
  const { bitcoin } = market;
  const isIn = (day: number): boolean | null => {
    const i = bitcoin.at(day);
    return i < 0 ? null : (inside[i] as boolean);
  };
  return {
    picksOn: () => true,
    entries: (day, held) => (isIn(day) === true && !held.has(bitcoin) ? [{ coin: bitcoin, stop: null }] : []),
    exit: (_coin, day) => (isIn(day) === false ? leave : null),
    checks: (coin, day) => runChecks(conditions, coin, day),
  };
}

/** Rules that judge every altcoin by itself: buy when all conditions hold, the most traded coins first. */
function coinRules(
  market: Market,
  conditions: readonly Condition[],
  exit: (coin: CoinHistory, i: number) => string | null,
  stop: (coin: CoinHistory, i: number) => number | null = () => null,
): Rules {
  return {
    picksOn: () => true,
    entries: (day, held) => {
      const found: { coin: CoinHistory; stop: number | null; dollars: number }[] = [];
      for (const coin of market.coins) {
        const i = coin.at(day);
        if (i < 0 || held.has(coin) || !market.eligible(coin, day)) continue;
        if (!conditions.every((c) => c.ok(coin, i, day))) continue;
        found.push({ coin, stop: stop(coin, i), dollars: read(coin.averageDollars(), i) ?? 0 });
      }
      return found.sort((a, b) => b.dollars - a.dollars).map(({ coin, stop: s }) => ({ coin, stop: s }));
    },
    exit: (coin, day) => {
      const i = coin.at(day);
      return i < 0 ? null : exit(coin, i);
    },
    checks: (coin, day) => runChecks(conditions, coin, day),
  };
}

/** Epoch day 3 was a Sunday, so a 7-day rhythm picks at Sunday's close. */
const PICK_ANCHOR = 3;
export const isPickDay = (day: number, every: number): boolean => (day - PICK_ANCHOR) % every === 0;

interface Placed {
  place: number;
  /** What the coins are ordered by. */
  score: number;
  /** Relative strength over each period, for the strategy that asks for it. */
  strengths?: number[];
}

/** Rules that rank all coins against each other every few days and check a price floor daily. */
function rankingRules(
  market: Market,
  every: number,
  rank: (coins: readonly CoinHistory[], day: number) => { coin: CoinHistory; score: number; strengths?: number[] }[],
  conditions: (find: (coin: CoinHistory, day: number) => Placed | null, count: (day: number) => number) => readonly Condition[],
  floor: (coin: CoinHistory, i: number) => string | null,
  leaves: (placed: Placed | null) => string | null,
): Rules {
  let rankedDay = Number.NaN;
  let rankedHeld: ReadonlySet<CoinHistory> | null = null;
  let places = new Map<CoinHistory, Placed>();
  const ranking = (day: number, held: ReadonlySet<CoinHistory>): Map<CoinHistory, Placed> => {
    if (day !== rankedDay || held !== rankedHeld) {
      // Held coins stay in the ranking even on a day too quiet for them to be bought.
      const pool = market.coins.filter((c) => c.at(day) >= 0 && (held.has(c) || market.eligible(c, day)));
      const ordered = rank(pool, day).sort((a, b) => b.score - a.score);
      places = new Map(ordered.map(({ coin, ...rest }, k) => [coin, { place: k + 1, ...rest }]));
      rankedDay = day;
      rankedHeld = held;
    }
    return places;
  };
  const nothing: ReadonlySet<CoinHistory> = new Set();
  let current: ReadonlySet<CoinHistory> = nothing;
  const list = conditions(
    (coin, day) => ranking(day, current).get(coin) ?? null,
    (day) => ranking(day, current).size,
  );
  return {
    picksOn: (day) => isPickDay(day, every),
    entries: (day, held) => {
      if (!isPickDay(day, every)) return [];
      current = held;
      const picks: CoinHistory[] = [];
      for (const coin of ranking(day, held).keys()) {
        if (held.has(coin) || !market.eligible(coin, day)) continue;
        const i = coin.at(day);
        if (list.every((c) => c.ok(coin, i, day))) picks.push(coin);
      }
      return picks.map((coin) => ({ coin, stop: null }));
    },
    exit: (coin, day, held) => {
      const i = coin.at(day);
      if (i < 0) return null;
      const broke = floor(coin, i);
      if (broke !== null) return broke;
      if (!isPickDay(day, every)) return null;
      return leaves(ranking(day, held).get(coin) ?? null);
    },
    checks: (coin, day) => {
      current = nothing;
      return runChecks(list, coin, day);
    },
  };
}

/** Each value's place among all values, 0 for the lowest and 100 for the highest. */
export function percentiles(values: readonly number[]): number[] {
  const order = values.map((value, index) => ({ value, index })).sort((a, b) => a.value - b.value);
  const out = new Array<number>(values.length).fill(0);
  if (values.length < 2) return out;
  // Equal values share the middle of their places, so the input order never decides.
  for (let from = 0; from < order.length; ) {
    let to = from;
    while (to + 1 < order.length && (order[to + 1] as { value: number }).value === (order[from] as { value: number }).value) to++;
    for (let k = from; k <= to; k++) out[(order[k] as { index: number }).index] = ((from + to) / 2 / (values.length - 1)) * 100;
    from = to + 1;
  }
  return out;
}

// ------------------------------------------------- conditions used by several rules

const aboveEma = (period: number): Condition => ({
  label: `Price is above its ${period}-day average`,
  ok: (coin, i) => above(coin.closes[i] as number, read(coin.ema(period), i)),
  detail: (coin, i) => versus(coin.closes[i] as number, read(coin.ema(period), i)),
});

const volumeAtLeast = (times: number, label: string): Condition => ({
  label,
  ok: (coin, i) => {
    const ratio = read(coin.volumeRatio(20), i);
    return ratio !== null && (times === 1 ? ratio > 1 : ratio >= times);
  },
  detail: (coin, i) => {
    const ratio = read(coin.volumeRatio(20), i);
    return ratio === null ? "not enough history yet" : `${ratio.toFixed(1)} times the normal volume`;
  },
});

// ------------------------------------------------------------- Bitcoin

/** After each close: in once the fast average is above the slow one (and the price above `floor`), out when it drops below. */
export function crossState(coin: CoinHistory, fast: number, slow: number, floor: Series | null): boolean[] {
  const f = coin.ema(fast);
  const s = coin.ema(slow);
  let inside = false;
  return coin.closes.map((close, i) => {
    if (!above(f[i] ?? null, s[i] ?? null)) inside = false;
    else if (floor === null || above(close, floor[i] ?? null)) inside = true;
    return inside;
  });
}

/** In after `closes` closes in a row above the average, out after as many below it. */
export function averageState(coin: CoinHistory, period: number, closes: number): boolean[] {
  const average = coin.sma(period);
  let inside = false;
  let over = 0;
  let under = 0;
  return coin.closes.map((close, i) => {
    const a = average[i] ?? null;
    if (a === null) return false;
    if (close > a) {
      over++;
      under = 0;
    } else {
      under++;
      over = 0;
    }
    if (over >= closes) inside = true;
    if (under >= closes) inside = false;
    return inside;
  });
}

/** In at a close above the previous `enter` days' high, out at a close below the previous `leave` days' low. */
export function channelState(coin: CoinHistory, enter: number, leave: number): boolean[] {
  const high = coin.priorHigh(enter);
  const low = coin.priorLow(leave);
  let inside = false;
  return coin.closes.map((close, i) => {
    if (!inside && above(close, high[i] ?? null)) inside = true;
    else if (inside && above(low[i] ?? null, close)) inside = false;
    return inside;
  });
}

const cross = (fast: number, slow: number): Condition => ({
  label: `${fast}-day average is above the ${slow}-day`,
  ok: (coin, i) => above(read(coin.ema(fast), i), read(coin.ema(slow), i)),
  detail: (coin, i) => versus(read(coin.ema(fast), i), read(coin.ema(slow), i)),
});
const aboveSma = (period: number): Condition => ({
  label: `Price is above its ${period}-day average`,
  ok: (coin, i) => above(coin.closes[i] as number, read(coin.sma(period), i)),
  detail: (coin, i) => versus(coin.closes[i] as number, read(coin.sma(period), i)),
});

const BITCOIN: StrategyDef[] = [
  {
    id: "btc1",
    group: "bitcoin",
    name: "Bitcoin 1: short trend",
    traderName: "EMA 12/21 Crossover",
    idea: "Be in Bitcoin while its short-term trend points up, and in cash otherwise.",
    settings: [
      { key: "pair", label: "Averages", options: choices(["12/21", "10/20", "9/21", "12/26"], (v) => `${v} days`), standard: "12/21" },
      { key: "filter", label: "Buy only above the 200-day average", options: [{ value: "yes", label: "Yes" }, { value: "no", label: "No" }], standard: "yes" },
    ],
    describe: (s) => {
      const [fast, slow] = pairOf(s.pair as string);
      const buy = [`The ${fast}-day average is above the ${slow}-day`];
      if (s.filter === "yes") buy.push("The price is above the 200-day average, on the same day or later");
      return { buy, sell: [`The ${fast}-day average drops below the ${slow}-day`] };
    },
    build: (s, market) => {
      const [fast, slow] = pairOf(s.pair as string);
      const filtered = s.filter === "yes";
      const state = crossState(market.bitcoin, fast, slow, filtered ? market.bitcoin.sma(200) : null);
      return bitcoinRules(market, state, `the ${fast}-day average dropped below the ${slow}-day`, filtered ? [cross(fast, slow), aboveSma(200)] : [cross(fast, slow)]);
    },
  },
  {
    id: "btc2",
    group: "bitcoin",
    name: "Bitcoin 2: long trend",
    traderName: "EMA 50/200 Trend Filter",
    idea: "Follow the long-term trend: the golden cross in, the death cross out.",
    settings: [{ key: "pair", label: "Averages", options: choices(["40/180", "50/200", "60/200"], (v) => `${v} days`), standard: "50/200" }],
    describe: (s) => {
      const [fast, slow] = pairOf(s.pair as string);
      return { buy: [`The ${fast}-day average rises above the ${slow}-day`], sell: [`The ${fast}-day average drops below the ${slow}-day`] };
    },
    build: (s, market) => {
      const [fast, slow] = pairOf(s.pair as string);
      return bitcoinRules(market, crossState(market.bitcoin, fast, slow, null), `the ${fast}-day average dropped below the ${slow}-day`, [cross(fast, slow)]);
    },
  },
  {
    id: "btc3",
    group: "bitcoin",
    name: "Bitcoin 3: above the long average",
    traderName: "SMA 200 Price Crossover",
    idea: "Be in Bitcoin while the price is above its long-term average.",
    settings: [
      { key: "period", label: "Average", options: choices([150, 180, 200, 220], (v) => `${v} days`), standard: "200" },
      { key: "closes", label: "Closes in a row needed", options: choices([1, 2, 3]), standard: "1" },
    ],
    describe: (s) => {
      const times = s.closes === "1" ? "" : `, ${s.closes} days in a row`;
      return { buy: [`The price closes above the ${s.period}-day average${times}`], sell: [`The price closes below the ${s.period}-day average${times}`] };
    },
    build: (s, market) => {
      const period = Number(s.period);
      return bitcoinRules(market, averageState(market.bitcoin, period, Number(s.closes)), `it closed below the ${period}-day average`, [aboveSma(period)]);
    },
  },
  {
    id: "btc4",
    group: "bitcoin",
    name: "Bitcoin 4: breakout",
    traderName: "Donchian Channel Breakout",
    idea: "Buy when Bitcoin breaks above its recent range, leave when it falls out of the bottom.",
    settings: [
      { key: "enter", label: "Highest price of", options: choices([20, 40, 55], (v) => `${v} days`), standard: "55" },
      { key: "leave", label: "Lowest price of", options: choices([10, 20, 30], (v) => `${v} days`), standard: "20" },
    ],
    describe: (s) => ({ buy: [`The price closes above its highest point of the ${s.enter} days before`], sell: [`The price closes below its lowest point of the ${s.leave} days before`] }),
    build: (s, market) => {
      const enter = Number(s.enter);
      const leave = Number(s.leave);
      return bitcoinRules(market, channelState(market.bitcoin, enter, leave), `it closed below the lowest price of ${leave} days`, [
        {
          label: `Closed above the highest price of the ${enter} days before`,
          ok: (coin, i) => above(coin.closes[i] as number, read(coin.priorHigh(enter), i)),
          detail: (coin, i) => versus(coin.closes[i] as number, read(coin.priorHigh(enter), i)),
        },
      ]);
    },
  },
  {
    id: "btc5",
    group: "bitcoin",
    name: "Bitcoin 5: momentum",
    traderName: "RSI 50 Momentum Crossover",
    idea: "Be in Bitcoin while recent rises outweigh recent falls.",
    settings: [
      { key: "period", label: "RSI over", options: choices([10, 14, 21], (v) => `${v} days`), standard: "14" },
      { key: "level", label: "Level", options: choices([45, 50, 55]), standard: "50" },
    ],
    describe: (s) => ({ buy: [`The RSI over ${s.period} days rises above ${s.level}`], sell: [`The RSI falls back to ${s.level} or lower`] }),
    build: (s, market) => {
      const period = Number(s.period);
      const level = Number(s.level);
      const values = market.bitcoin.rsi(period);
      return bitcoinRules(market, values.map((v) => above(v, level)), `the RSI fell to ${level} or lower`, [
        {
          label: `RSI over ${period} days is above ${level}`,
          ok: (coin, i) => above(read(coin.rsi(period), i), level),
          detail: (coin, i) => {
            const v = read(coin.rsi(period), i);
            return v === null ? "not enough history yet" : `RSI is ${v.toFixed(0)}`;
          },
        },
      ]);
    },
  },
];

// ------------------------------------------------------------- altcoins

/** Below this place a coin of strategy 1 or 5 is sold on the next pick day. */
const KEEP_WITHIN = 20;
const RHYTHM = 7;

/** How much more the coin rose than Bitcoin over `days`, as a fraction; null when either is unknown. */
export function strengthOverBitcoin(coin: CoinHistory, bitcoin: CoinHistory, day: number, days: number): number | null {
  const own = read(coin.change(days), coin.at(day));
  const btc = read(bitcoin.change(days), bitcoin.at(day));
  return own === null || btc === null ? null : own - btc;
}

/** Whether the coin's 12-day average is above its 21-day one when it is priced in Bitcoin; null when unknown. */
export function strongerThanBitcoin(coin: CoinHistory, bitcoin: CoinHistory, day: number): boolean | null {
  const i = coin.at(day);
  const fast = read(coin.emaIn(bitcoin, 12), i);
  const slow = read(coin.emaIn(bitcoin, 21), i);
  return fast === null || slow === null ? null : fast > slow;
}

const ALTCOINS: StrategyDef[] = [
  {
    id: "alt1",
    group: "altcoin",
    name: "Altcoin 1: stronger than Bitcoin",
    traderName: "Relative Strength vs. BTC",
    idea: "Every week, hold the coins that beat Bitcoin by the most.",
    settings: [
      { key: "periods", label: "Compared over", options: choices(["30/90", "7/30/90", "14/30/60", "7/14/30"], (v) => `${v} days`), standard: "30/90" },
      { key: "top", label: "Buy from the top", options: choices([5, 10, 15]), standard: "10" },
      { key: "average", label: "Average", options: choices([50, 100, 200], (v) => `${v} days`), standard: "50" },
    ],
    describe: (s) => ({
      buy: [
        `It rose more than Bitcoin over ${(s.periods as string).split("/").join(", ")} days`,
        `It is among the ${s.top} that beat Bitcoin by the most`,
        `The price is above its ${s.average}-day average`,
        "More is traded than on a normal day",
      ],
      sell: [`It drops out of the top ${KEEP_WITHIN} on a weekly pick day`, `Or it closes below its ${s.average}-day average, on any day`],
    }),
    build: (s, market) => {
      const periods = (s.periods as string).split("/").map(Number);
      const top = Number(s.top);
      const average = Number(s.average);
      return rankingRules(
        market,
        RHYTHM,
        (coins, day) =>
          coins.flatMap((coin) => {
            const strengths = periods.map((p) => strengthOverBitcoin(coin, market.bitcoin, day, p));
            if (strengths.some((x) => x === null)) return [];
            const known = strengths as number[];
            return [{ coin, score: known.reduce((a, b) => a + b, 0) / known.length, strengths: known }];
          }),
        (find, count) => [
          ...periods.map((p, k): Condition => ({
            label: `Beat Bitcoin over ${p} days`,
            ok: (coin, _i, day) => (find(coin, day)?.strengths?.[k] ?? 0) > 0,
            detail: (coin, _i, day) => {
              const x = find(coin, day)?.strengths?.[k];
              return x === undefined ? "not enough history yet" : `${signed(x, " points")} against Bitcoin`;
            },
          })),
          {
            label: `Among the ${top} strongest`,
            ok: (coin, _i, day) => (find(coin, day)?.place ?? Infinity) <= top,
            detail: (coin, _i, day) => {
              const p = find(coin, day);
              return p === null ? "not in the ranking" : `place ${p.place} of ${count(day)}`;
            },
          },
          aboveEma(average),
          volumeAtLeast(1, "More is traded than on a normal day"),
        ],
        (coin, i) => (above(read(coin.ema(average), i), coin.closes[i] as number) ? `it closed below its ${average}-day average` : null),
        (placed) => (placed === null || placed.place > KEEP_WITHIN ? `it dropped out of the top ${KEEP_WITHIN}` : null),
      );
    },
  },
  {
    id: "alt2",
    group: "altcoin",
    name: "Altcoin 2: volume breakout",
    traderName: "Volume Explosion + Price Breakout",
    idea: "Buy a coin that breaks its recent high while far more of it is traded than usual.",
    settings: [
      { key: "high", label: "Highest price of", options: choices([20, 30, 55], (v) => `${v} days`), standard: "20" },
      { key: "volume", label: "Volume at least", options: choices(["1.5", "2", "2.5", "3"], (v) => `${v} times normal`), standard: "2" },
      { key: "exit", label: "Sell below the average of", options: choices([20, 30, 50], (v) => `${v} days`), standard: "20" },
    ],
    describe: (s) => ({
      buy: [`It closes above its highest price of the ${s.high} days before`, `At least ${s.volume} times the normal volume is traded`, "The price is above its 50-day average", "Bitcoin is above its 200-day average"],
      sell: [`It closes below its ${s.exit}-day average`, "Or the price falls to the lowest point of the breakout day, at any time"],
    }),
    build: (s, market) => {
      const high = Number(s.high);
      const exit = Number(s.exit);
      const { bitcoin } = market;
      return coinRules(
        market,
        [
          {
            label: `Closed above the highest price of the ${high} days before`,
            ok: (coin, i) => above(coin.closes[i] as number, read(coin.priorHigh(high), i)),
            detail: (coin, i) => versus(coin.closes[i] as number, read(coin.priorHigh(high), i)),
          },
          volumeAtLeast(Number(s.volume), `Volume is at least ${s.volume} times normal`),
          aboveEma(50),
          {
            label: "Bitcoin is above its 200-day average",
            ok: (_coin, _i, day) => {
              const b = bitcoin.at(day);
              return b >= 0 && above(bitcoin.closes[b] as number, read(bitcoin.sma(200), b));
            },
            detail: (_coin, _i, day) => {
              const b = bitcoin.at(day);
              return b < 0 ? "no Bitcoin price for this day" : versus(bitcoin.closes[b] as number, read(bitcoin.sma(200), b));
            },
          },
        ],
        (coin, i) => (above(read(coin.ema(exit), i), coin.closes[i] as number) ? `it closed below its ${exit}-day average` : null),
        (coin, i) => coin.bars[i]?.low ?? null,
      );
    },
  },
  {
    id: "alt3",
    group: "altcoin",
    name: "Altcoin 3: new trend",
    traderName: "EMA 20/50 Crossover",
    idea: "Buy a coin on the day its medium-term trend turns up.",
    settings: [{ key: "pair", label: "Averages", options: choices(["15/40", "20/50", "30/60"], (v) => `${v} days`), standard: "20/50" }],
    describe: (s) => {
      const [fast, slow] = pairOf(s.pair as string);
      return { buy: [`The ${fast}-day average rises above the ${slow}-day that day`, `The price is above its ${slow}-day average`, "More is traded than on a normal day"], sell: [`The ${fast}-day average drops below the ${slow}-day`] };
    },
    build: (s, market) => {
      const [fast, slow] = pairOf(s.pair as string);
      return coinRules(
        market,
        [
          {
            label: `The ${fast}-day average rose above the ${slow}-day that day`,
            ok: (coin, i) => {
              const f = read(coin.ema(fast), i - 1);
              const sl = read(coin.ema(slow), i - 1);
              return f !== null && sl !== null && f <= sl && above(read(coin.ema(fast), i), read(coin.ema(slow), i));
            },
            detail: (coin, i) => {
              const f = read(coin.ema(fast), i);
              const sl = read(coin.ema(slow), i);
              return above(f, sl) && above(read(coin.ema(fast), i - 1), read(coin.ema(slow), i - 1)) ? `already above since an earlier day (${versus(f, sl)})` : versus(f, sl);
            },
          },
          aboveEma(slow),
          volumeAtLeast(1, "More is traded than on a normal day"),
        ],
        (coin, i) => (above(read(coin.ema(slow), i), read(coin.ema(fast), i)) ? `its ${fast}-day average dropped below the ${slow}-day` : null),
      );
    },
  },
  {
    id: "alt4",
    group: "altcoin",
    name: "Altcoin 4: quiet coin wakes up",
    traderName: "Bollinger Band Squeeze Breakout",
    idea: "Buy a coin that has been unusually quiet and starts to rise.",
    settings: [{ key: "bands", label: "Bollinger Bands", options: choices(["20/2", "20/2.5", "25/2"]), standard: "20/2" }],
    describe: (s) => {
      const [period] = pairOf(s.bands as string);
      return {
        buy: ["Its price range is narrower than on 80 of the last 100 days", "It closes above the upper Bollinger Band, the top of its normal range", "At least 1.5 times the normal volume is traded", "The price is above its 50-day average"],
        sell: [`It closes below its ${period}-day average, the middle of the band`],
      };
    },
    build: (s, market) => {
      const [period, width] = pairOf(s.bands as string);
      return coinRules(
        market,
        [
          {
            label: "It has been quiet",
            ok: (coin, i) => {
              const r = read(coin.bandWidthRank(period, width, 100), i);
              return r !== null && r < 20;
            },
            detail: (coin, i) => {
              const r = read(coin.bandWidthRank(period, width, 100), i);
              return r === null ? "not enough history yet" : `its price range is narrower than on ${Math.round(100 - r)} of the last 100 days (80 needed)`;
            },
          },
          {
            label: "It closed above its normal range",
            ok: (coin, i) => above(coin.closes[i] as number, read(coin.bandUpper(period, width), i)),
            detail: (coin, i) => versus(coin.closes[i] as number, read(coin.bandUpper(period, width), i)),
          },
          volumeAtLeast(1.5, "Volume is at least 1.5 times normal"),
          aboveEma(50),
        ],
        (coin, i) => (above(read(coin.bandMiddle(period), i), coin.closes[i] as number) ? `it closed below its ${period}-day average` : null),
      );
    },
  },
  {
    id: "alt5",
    group: "altcoin",
    name: "Altcoin 5: momentum ranking",
    traderName: "Momentum Ranking",
    idea: "Score every coin on its recent rise and volume, and hold the best.",
    settings: [
      { key: "buy", label: "Buy above a score of", options: choices([65, 70, 75, 80]), standard: "75" },
      { key: "sell", label: "Sell below", options: choices([45, 50, 55, 60]), standard: "60" },
      { key: "top", label: "Buy from the top", options: choices([5, 10, 15]), standard: "10" },
      { key: "every", label: "Pick every", options: choices([3, 7, 14], (v) => `${v} days`), standard: "7" },
    ],
    describe: (s) => ({
      buy: [`Its score is above ${s.buy} of 100`, `It is in the top ${s.top}`, "The price is above its 50-day average", "More is traded than on a normal day"],
      sell: [`On a pick day (every ${s.every} days): its score is below ${s.sell} or it is out of the top ${KEEP_WITHIN}`, "Or it closes below its 50-day average, on any day"],
    }),
    build: (s, market) => {
      const buy = Number(s.buy);
      const sell = Number(s.sell);
      const top = Number(s.top);
      return rankingRules(
        market,
        Number(s.every),
        (coins, day) => momentumScores(coins, market.bitcoin, day),
        (find, count) => [
          {
            label: `Score above ${buy}`,
            ok: (coin, _i, day) => (find(coin, day)?.score ?? 0) > buy,
            detail: (coin, _i, day) => {
              const p = find(coin, day);
              return p === null ? "not in the ranking" : `score ${p.score.toFixed(0)} of 100`;
            },
          },
          {
            label: `In the top ${top}`,
            ok: (coin, _i, day) => (find(coin, day)?.place ?? Infinity) <= top,
            detail: (coin, _i, day) => {
              const p = find(coin, day);
              return p === null ? "not in the ranking" : `place ${p.place} of ${count(day)}`;
            },
          },
          aboveEma(50),
          volumeAtLeast(1, "More is traded than on a normal day"),
        ],
        (coin, i) => (above(read(coin.ema(50), i), coin.closes[i] as number) ? "it closed below its 50-day average" : null),
        (placed) => (placed === null || placed.place > KEEP_WITHIN ? `it dropped out of the top ${KEEP_WITHIN}` : placed.score < sell ? `its score fell below ${sell}` : null),
      );
    },
  },
];

const MOMENTUM_WEIGHTS = { week: 0.2, month: 0.25, quarter: 0.2, strength: 0.2, volume: 0.15 };

/** Strategy 5's score: each part is the coin's place among all coins (0-100), then weighted. */
export function momentumScores(coins: readonly CoinHistory[], bitcoin: CoinHistory, day: number): { coin: CoinHistory; score: number }[] {
  const rows = coins.flatMap((coin) => {
    const i = coin.at(day);
    const week = read(coin.change(7), i);
    const month = read(coin.change(30), i);
    const quarter = read(coin.change(90), i);
    const volume = read(coin.volumeTrend(), i);
    const strength = strengthOverBitcoin(coin, bitcoin, day, 30);
    return week === null || month === null || quarter === null || volume === null || strength === null ? [] : [{ coin, week, month, quarter, volume, strength }];
  });
  const scores = new Array<number>(rows.length).fill(0);
  for (const part of Object.keys(MOMENTUM_WEIGHTS) as (keyof typeof MOMENTUM_WEIGHTS)[]) {
    percentiles(rows.map((r) => r[part])).forEach((p, k) => {
      scores[k] = (scores[k] as number) + MOMENTUM_WEIGHTS[part] * p;
    });
  }
  return rows.map((r, k) => ({ coin: r.coin, score: scores[k] as number }));
}

export const STRATEGIES: readonly StrategyDef[] = [...BITCOIN, ...ALTCOINS];

export function strategyById(id: string): StrategyDef {
  const def = STRATEGIES.find((s) => s.id === id);
  if (def === undefined) throw new Error(`there is no crypto strategy called ${id}`);
  return def;
}

export const standardSettings = (def: StrategyDef): Settings => Object.fromEntries(def.settings.map((s) => [s.key, s.standard]));

/** The chosen settings; anything missing or no longer offered falls back to the standard value. */
export function readSettings(def: StrategyDef, raw: unknown): Settings {
  const given = typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : {};
  return Object.fromEntries(def.settings.map((s) => [s.key, s.options.some((o) => o.value === given[s.key]) ? (given[s.key] as string) : s.standard]));
}

/** One text for one combination of settings; the past-results test files its rows under it. */
export const settingsKey = (def: StrategyDef, s: Settings): string => def.settings.map((x) => s[x.key]).join("|");

export function everyCombination(def: StrategyDef): Settings[] {
  return def.settings.reduce<Settings[]>((sets, setting) => sets.flatMap((set) => setting.options.map((o) => ({ ...set, [setting.key]: o.value }))), [{}]);
}

/** The switch for altcoin buys: Bitcoin strategy 1 as written, whatever is chosen for the strategy itself. */
export function bitcoinSwitch(bitcoin: CoinHistory): (day: number) => boolean {
  const state = crossState(bitcoin, 12, 21, bitcoin.sma(200));
  return (day) => {
    const i = bitcoin.at(day);
    return i >= 0 && (state[i] as boolean);
  };
}
