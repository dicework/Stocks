/**
 * The crypto paper record: every strategy with its standard settings, followed from the
 * day the owner started, with simulated money and prices nobody knew at the time.
 *
 * It always uses the standard settings, so trying other settings on the page cannot
 * change the record. The altcoin strategies are followed twice, with and without the
 * Bitcoin switch. A day the computer was off is worked through at the next scan.
 */

import type { CryptoConfig } from "../config.ts";
import { type CoinHistory, dayText } from "../core/coin-history.ts";
import { advance, type CryptoAccount, type CryptoTrade, emptyAccount } from "../engine/crypto-account.ts";
import { bitcoinSwitch, type Market, STRATEGIES, standardSettings, type StrategyId } from "../engine/crypto-strategies.ts";

export const CRYPTO_PAPER_VERSION = 1;

export interface CryptoPaper {
  version: number;
  /** The close the first decisions were taken at. */
  startedDay: number;
  /** One account per strategy; see paperKey. */
  accounts: Record<string, CryptoAccount>;
}

export const paperKey = (id: StrategyId, gated: boolean): string => (gated ? `${id}+switch` : id);

const everyAccount = (): { id: StrategyId; gated: boolean }[] => STRATEGIES.flatMap((s) => (s.group === "altcoin" ? [{ id: s.id, gated: false }, { id: s.id, gated: true }] : [{ id: s.id, gated: false }]));

export const emptyCryptoPaper = (day: number): CryptoPaper => ({
  version: CRYPTO_PAPER_VERSION,
  startedDay: day,
  accounts: Object.fromEntries(everyAccount().map(({ id, gated }) => [paperKey(id, gated), emptyAccount(day - 1)])),
});

/** Coins the record holds or is about to buy: their candles are needed whatever the filters say today. */
export function paperSymbols(paper: CryptoPaper): string[] {
  return [...new Set(Object.values(paper.accounts).flatMap((a) => [...a.positions.map((p) => p.symbol), ...a.buys.map((b) => b.symbol)]))];
}

/** Moves every account to `day`. An account that cannot move stays where it is and is named in `problems`. */
export function advanceCryptoPaper(paper: CryptoPaper, market: Market, day: number, config: CryptoConfig): { paper: CryptoPaper; problems: string[] } {
  const problems: string[] = [];
  const on = bitcoinSwitch(market.bitcoin);
  const accounts = { ...paper.accounts };
  for (const def of STRATEGIES) {
    const alt = def.group === "altcoin";
    const rules = def.build(standardSettings(def), market);
    for (const gated of alt ? [false, true] : [false]) {
      const key = paperKey(def.id, gated);
      const account = accounts[key] ?? emptyAccount(day - 1);
      try {
        accounts[key] = advance(account, rules, market, day, { slots: alt ? config.maxCoins : 1, costPct: alt ? config.altcoinCostPct : config.bitcoinCostPct, ...(gated ? { allowed: on } : {}) });
      } catch (error) {
        problems.push(`The paper record of ${def.name} waits: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }
  return { paper: { ...paper, accounts }, problems };
}

export interface CryptoPaperRow {
  /** Change of the money since the start, in percent. */
  netPct: number;
  /** What holding Bitcoin did over the same days, in percent. */
  btcPct: number | null;
  open: number;
  closed: number;
  won: number;
  /** Closed trades that did better than Bitcoin over the same days. */
  beatBtc: number;
  /** Average result of closed trades by the coin's trend against Bitcoin at the signal: does it matter? */
  byStrength: { stronger: { trades: number; averagePct: number | null }; weaker: { trades: number; averagePct: number | null } };
  recent: (Pick<CryptoTrade, "symbol" | "pct" | "btcPct" | "reason"> & { from: string; to: string })[];
}

const average = (trades: readonly CryptoTrade[]): number | null => (trades.length === 0 ? null : trades.reduce((s, t) => s + t.pct, 0) / trades.length);

export function cryptoPaperRow(paper: CryptoPaper, key: string, bitcoin: CoinHistory): CryptoPaperRow | null {
  const account = paper.accounts[key];
  if (account === undefined) return null;
  const from = bitcoin.bars[bitcoin.at(paper.startedDay + 1)]?.open;
  const to = bitcoin.closes[bitcoin.at(account.day)];
  const stronger = account.trades.filter((t) => t.strongerThanBtc === true);
  const weaker = account.trades.filter((t) => t.strongerThanBtc === false);
  return {
    netPct: (account.value - 1) * 100,
    btcPct: from === undefined || to === undefined ? null : (to / from - 1) * 100,
    open: account.positions.length,
    closed: account.trades.length,
    won: account.trades.filter((t) => t.pct > 0).length,
    beatBtc: account.trades.filter((t) => t.btcPct !== null && t.pct > t.btcPct).length,
    byStrength: { stronger: { trades: stronger.length, averagePct: average(stronger) }, weaker: { trades: weaker.length, averagePct: average(weaker) } },
    recent: account.trades.slice(-10).reverse().map((t) => ({ symbol: t.symbol, pct: t.pct, btcPct: t.btcPct, reason: t.reason, from: dayText(t.enteredDay), to: dayText(t.exitedDay) })),
  };
}
