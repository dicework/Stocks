/**
 * Follows one crypto strategy day by day with simulated money: signals at the close,
 * orders at the next open, costs on both sides, spot only.
 *
 * The past-results test, the paper record and today's HOLD list all move forward through
 * `advance`, so there is one version of how a rule is followed. The account is plain data
 * and can be saved and continued the next day.
 */

import type { CoinHistory } from "../core/coin-history.ts";
import { type Market, type Rules, strongerThanBitcoin } from "./crypto-strategies.ts";

export interface CryptoPosition {
  symbol: string;
  units: number;
  /** Money spent on it, costs included, as a share of the starting money. */
  paid: number;
  enteredDay: number;
  entryPrice: number;
  stop: number | null;
  lastPrice: number;
  /** Set at the close whose rule says to sell; the sale happens at the next open. */
  sell: string | null;
  /** Whether the coin was in an uptrend against Bitcoin when the signal came. */
  strongerThanBtc: boolean | null;
}

export interface CryptoTrade {
  symbol: string;
  enteredDay: number;
  exitedDay: number;
  entryPrice: number;
  exitPrice: number;
  /** Result after costs, in percent. */
  pct: number;
  /** What Bitcoin did from the same open to the same day, in percent. */
  btcPct: number | null;
  reason: string;
  strongerThanBtc: boolean | null;
}

export interface CryptoOrder {
  symbol: string;
  stop: number | null;
  strongerThanBtc: boolean | null;
}

export interface CryptoAccount {
  /** The last day that was worked through. */
  day: number;
  cash: number;
  /** Cash and coins at the last close; the account starts at 1. */
  value: number;
  positions: CryptoPosition[];
  /** Bought at the next open. */
  buys: CryptoOrder[];
  trades: CryptoTrade[];
}

export interface FollowOptions {
  /** Most coins at once; each gets an equal part of the money. */
  slots: number;
  /** Fee and slippage of one side, in percent. */
  costPct: number;
  /** When given, nothing new is bought while it says no; coins already held follow their own rule. */
  allowed?: (day: number) => boolean;
  /** Called with the account's value after each close. */
  onClose?: (value: number, day: number) => void;
}

/** An account that takes its first decision at the close after `day`. */
export const emptyAccount = (day: number): CryptoAccount => ({ day, cash: 1, value: 1, positions: [], buys: [], trades: [] });

/** A gap to a later open can jump over the stop; the sale then happens at that open. */
const stopPrice = (open: number, stop: number): number => Math.min(open, stop);

/** Works through every day after the account's own up to `toDay`. Returns a new account. */
export function advance(account: CryptoAccount, rules: Rules, market: Market, toDay: number, options: FollowOptions): CryptoAccount {
  const { bitcoin } = market;
  const coins = new Map<string, CoinHistory>([...market.coins, bitcoin].map((c) => [c.symbol, c]));
  const keep = 1 - options.costPct / 100;
  let { cash, value } = account;
  let positions = account.positions.map((p) => ({ ...p }));
  let buys = account.buys;
  const trades = [...account.trades];
  const historyOf = (symbol: string): CoinHistory => {
    const coin = coins.get(symbol);
    // Without its candles a held coin can be neither valued nor sold; guessing would falsify the record.
    if (coin === undefined) throw new Error(`no candles for ${symbol}, which is still held`);
    return coin;
  };
  const btcOpen = (day: number): number | null => bitcoin.bars[bitcoin.at(day)]?.open ?? null;

  for (let day = account.day + 1; day <= toDay; day++) {
    const close = (p: CryptoPosition, price: number, reason: string): void => {
      const got = p.units * price * keep;
      cash += got;
      const from = btcOpen(p.enteredDay);
      const to = btcOpen(day);
      trades.push({
        symbol: p.symbol,
        enteredDay: p.enteredDay,
        exitedDay: day,
        entryPrice: p.entryPrice,
        exitPrice: price,
        pct: (got / p.paid - 1) * 100,
        btcPct: from === null || to === null ? null : (to / from - 1) * 100,
        reason,
        strongerThanBtc: p.strongerThanBtc,
      });
      positions = positions.filter((x) => x !== p);
    };

    for (const p of [...positions]) {
      const bar = historyOf(p.symbol).bars[historyOf(p.symbol).at(day)];
      if (p.sell !== null && bar !== undefined) close(p, bar.open, p.sell);
    }
    for (const order of buys) {
      if (positions.length >= options.slots) break;
      const coin = historyOf(order.symbol);
      const bar = coin.bars[coin.at(day)];
      // No trading that day, or it opened below its own stop: the signal is gone.
      if (bar === undefined || (order.stop !== null && bar.open <= order.stop)) continue;
      const spend = Math.min(cash, value / options.slots);
      if (spend <= value * 1e-9) break;
      cash -= spend;
      positions.push({ symbol: order.symbol, units: (spend * keep) / bar.open, paid: spend, enteredDay: day, entryPrice: bar.open, stop: order.stop, lastPrice: bar.open, sell: null, strongerThanBtc: order.strongerThanBtc });
    }
    for (const p of [...positions]) {
      const coin = historyOf(p.symbol);
      const bar = coin.bars[coin.at(day)];
      if (bar === undefined) continue;
      if (p.stop !== null && bar.low <= p.stop) {
        close(p, stopPrice(bar.open, p.stop), "the price fell to its stop");
        continue;
      }
      p.lastPrice = bar.close;
      // Its last candle while the market goes on: the exchange stopped trading it.
      if (coin.lastDay === day && day < bitcoin.lastDay) close(p, bar.close, "it is no longer traded");
    }

    value = cash + positions.reduce((sum, p) => sum + p.units * p.lastPrice, 0);
    options.onClose?.(value, day);

    const heldNow: ReadonlySet<CoinHistory> = new Set(positions.map((p) => historyOf(p.symbol)));
    for (const p of positions) {
      if (p.sell === null && historyOf(p.symbol).at(day) >= 0) p.sell = rules.exit(historyOf(p.symbol), day, heldNow);
    }
    const allowed = options.allowed === undefined || options.allowed(day);
    buys = allowed
      ? rules.entries(day, heldNow).map(({ coin, stop }) => ({ symbol: coin.symbol, stop, strongerThanBtc: coin === bitcoin ? null : strongerThanBitcoin(coin, bitcoin, day) }))
      : [];
  }
  return { day: Math.max(account.day, toDay), cash, value, positions, buys, trades };
}
