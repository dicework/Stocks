/**
 * What a strategy says at one close: which coins to buy, keep or sell.
 *
 * HOLD needs a memory of what was bought before. It comes from following the same rule
 * over the past days without a limit on the number of coins, so the list shows every coin
 * the rule is in, not what one account could have afforded.
 */

import { type CoinHistory, dayText } from "../core/coin-history.ts";
import { advance, emptyAccount } from "./crypto-account.ts";
import { type Check, type Market, type Rules, type Settings, type StrategyDef, strongerThanBitcoin } from "./crypto-strategies.ts";

export type SignalState = "buy" | "wait" | "hold" | "sell";

export interface CoinSignal {
  symbol: string;
  /** `wait`: the rule says buy, but the Bitcoin switch is off. */
  state: SignalState;
  close: number;
  /** For a coin the rule already holds: the day and price it was bought at, and the change since, in percent. */
  since: string | null;
  entryPrice: number | null;
  changePct: number | null;
  stop: number | null;
  /** Why it is to be sold. */
  reason: string | null;
  strongerThanBtc: boolean | null;
}

export interface StrategySignals {
  coins: CoinSignal[];
  /** When the rule last left the market or a coin; for a Bitcoin rule in cash this is since when. */
  lastSale: string | null;
  /** The next close at which new coins are picked; null when every close counts. */
  nextPick: string | null;
}

/** How far back a held altcoin can have been bought: longer than any of the rules held one in the past. */
const LOOK_BACK_DAYS = 400;
const NO_LIMIT = 10_000;

export function signalsAt(def: StrategyDef, settings: Settings, market: Market, day: number, switchOn: ((day: number) => boolean) | null): StrategySignals {
  const { bitcoin } = market;
  const rules = def.build(settings, market);
  const alt = def.group === "altcoin";
  const start = alt ? Math.max(bitcoin.firstDay, day - LOOK_BACK_DAYS) : bitcoin.firstDay;
  const gated = alt && switchOn !== null;
  const account = advance(emptyAccount(start - 1), rules, market, day, { slots: alt ? NO_LIMIT : 1, costPct: 0, ...(gated ? { allowed: switchOn } : {}) });
  const bySymbol = new Map([...market.coins, bitcoin].map((c) => [c.symbol, c]));
  const closeOf = (coin: CoinHistory): number => coin.closes[coin.at(day)] ?? (coin.closes[coin.closes.length - 1] as number);

  const fresh = (symbol: string, stop: number | null, state: "buy" | "wait"): CoinSignal => {
    const coin = bySymbol.get(symbol) as CoinHistory;
    return { symbol, state, close: closeOf(coin), since: null, entryPrice: null, changePct: null, stop, reason: null, strongerThanBtc: coin === bitcoin ? null : strongerThanBitcoin(coin, bitcoin, day) };
  };
  const coins: CoinSignal[] = account.buys.map((b) => fresh(b.symbol, b.stop, "buy"));
  if (gated && !switchOn(day)) {
    const held = new Set(account.positions.map((p) => bySymbol.get(p.symbol) as CoinHistory));
    coins.push(...rules.entries(day, held).map((e) => fresh(e.coin.symbol, e.stop, "wait")));
  }
  for (const state of ["sell", "hold"] as const) {
    for (const p of account.positions.filter((x) => (x.sell === null) === (state === "hold")).sort((a, b) => b.enteredDay - a.enteredDay)) {
      const coin = bySymbol.get(p.symbol) as CoinHistory;
      const close = closeOf(coin);
      coins.push({
        symbol: p.symbol,
        state,
        close,
        since: dayText(p.enteredDay),
        entryPrice: p.entryPrice,
        changePct: (close / p.entryPrice - 1) * 100,
        stop: p.stop,
        reason: p.sell,
        strongerThanBtc: coin === bitcoin ? null : strongerThanBitcoin(coin, bitcoin, day),
      });
    }
  }
  const last = account.trades[account.trades.length - 1];
  return { coins, lastSale: last === undefined ? null : dayText(last.exitedDay - 1), nextPick: nextPick(rules, day) };
}

function nextPick(rules: Rules, day: number): string | null {
  for (let ahead = 1; ahead <= 31; ahead++) {
    if (rules.picksOn(day + ahead)) return ahead === 1 && rules.picksOn(day) ? null : dayText(day + ahead);
  }
  return null;
}

export interface CoinView {
  strategy: string;
  /** Null when the rule neither holds the coin nor buys it today. */
  state: SignalState | null;
  checks: Check[];
  /** The conditions are all met, but new coins are only picked on this day. */
  waitsFor: string | null;
}

/** One coin against one strategy: every buy condition with its numbers. */
export function coinAgainst(def: StrategyDef, settings: Settings, market: Market, day: number, coin: CoinHistory, signals: StrategySignals): CoinView {
  const rules = def.build(settings, market);
  const checks = rules.checks(coin, day);
  const state = signals.coins.find((s) => s.symbol === coin.symbol)?.state ?? null;
  return { strategy: def.id, state, checks, waitsFor: state === null && checks.every((c) => c.ok) && !rules.picksOn(day) ? signals.nextPick : null };
}

