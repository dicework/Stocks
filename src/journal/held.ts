/**
 * What every account holds right now, in one list, for the "What we have" page.
 *
 * It only reads the records the tabs keep. The owner's confirmed purchases stay apart
 * from the paper records and from Claude's month: those are simulations, and nothing
 * here may count them as something the owner owns.
 */

import { dayText } from "../core/coin-history.ts";
import { STRATEGIES } from "../engine/crypto-strategies.ts";
import { newYorkDate } from "../pipeline/scan.ts";
import type { Portfolio } from "../portfolio/portfolio.ts";
import type { AssetKind, ClaudePaper } from "./claude-paper.ts";
import { type CryptoPaper, paperKey } from "./crypto-paper.ts";
import type { GoldPaper } from "./gold-paper.ts";
import type { Journal } from "./journal.ts";
import type { TrendPaper } from "./trend-paper.ts";

export interface HeldLine {
  symbol: string;
  name: string | null;
  kind: AssetKind;
  /** Whose purchase it is, such as "Trends". */
  account: string;
  /** The day it was bought, YYYY-MM-DD. */
  bought: string;
  /** Null for the crypto strategies: they follow parts of their money, not amounts. */
  shares: number | null;
  priceThen: number;
  /** The last price its own record saw, and its day; null before the first one. */
  priceNow: number | null;
  pricedOn: string | null;
  /** Of the price alone, before fees. */
  changePct: number | null;
}

/** Picked by a list, but not bought: it may never be. */
export interface WaitingLine {
  symbol: string;
  name: string | null;
  account: string;
  picked: string;
  /** The highest price it may be bought at; null when there is no limit. */
  upTo: number | null;
}

export interface HeldRecords {
  /** The owner's confirmed purchases, one entry per account. */
  mine: readonly { account: string; portfolio: Portfolio }[];
  claude: ClaudePaper | null;
  trends: TrendPaper | null;
  gold: GoldPaper | null;
  journals: readonly { account: string; journal: Journal }[];
  /** `useSwitch` picks the altcoin record the Crypto side shows; each strategy is followed with and without Bitcoin's rule. */
  crypto: { paper: CryptoPaper; useSwitch: boolean } | null;
  /** Names for the records that keep only the short name. */
  stockNames: ReadonlyMap<string, string | null>;
  coinNames: ReadonlyMap<string, string>;
}

export interface Held {
  mine: HeldLine[];
  paper: HeldLine[];
  waiting: WaitingLine[];
}

const change = (then: number, now: number | null): number | null => (now === null ? null : (now / then - 1) * 100);

/** Newest first; the same day keeps the order of the accounts. */
const newest = <T>(lines: T[], dayOf: (line: T) => string): T[] => lines.sort((a, b) => dayOf(b).localeCompare(dayOf(a)));

export function heldNow(r: HeldRecords): Held {
  const stock = (symbol: string): string | null => r.stockNames.get(symbol) ?? null;
  const coin = (symbol: string): string | null => r.coinNames.get(symbol) ?? null;
  const line = (l: Omit<HeldLine, "changePct">): HeldLine => ({ ...l, changePct: change(l.priceThen, l.priceNow) });
  const dayOrNull = (time: number | null): string | null => (time === null ? null : newYorkDate(time));

  const mine = r.mine.flatMap(({ account, portfolio }) =>
    portfolio.positions
      .filter((p) => p.status === "open")
      .map((p) => line({ symbol: p.symbol, name: stock(p.symbol), kind: "stock", account, bought: p.entryDate, shares: p.shares, priceThen: p.entryPrice, priceNow: p.markPrice, pricedOn: dayOrNull(p.markTime) })),
  );

  const paper: HeldLine[] = [];
  const waiting: WaitingLine[] = [];

  for (const h of r.claude?.holdings ?? []) {
    const pricedOn = h.kind === "coin" ? new Date(h.pricedAt).toISOString().slice(0, 10) : newYorkDate(h.pricedAt);
    paper.push(line({ symbol: h.symbol.slice(h.symbol.indexOf(":") + 1), name: h.name, kind: h.kind, account: "Claude", bought: h.entryDay, shares: h.shares, priceThen: h.entryPrice, priceNow: h.price, pricedOn }));
  }

  const lastSession = r.trends?.curve.at(-1)?.time ?? null;
  for (const h of r.trends?.holdings ?? []) {
    paper.push(line({ symbol: h.symbol, name: stock(h.symbol), kind: "stock", account: "Trends", bought: newYorkDate(h.entryTime), shares: h.shares, priceThen: h.entryPrice, priceNow: h.close, pricedOn: dayOrNull(lastSession) }));
  }
  for (const o of r.trends?.orders ?? []) {
    if (o.side === "buy") waiting.push({ symbol: o.symbol, name: stock(o.symbol), account: "Trends", picked: newYorkDate(o.placedAt), upTo: o.maxEntry });
  }

  for (const p of r.gold?.picks ?? []) {
    if (p.exit === null) paper.push(line({ symbol: p.symbol, name: p.name, kind: "stock", account: "Gold mines", bought: newYorkDate(p.entryTime), shares: p.shares, priceThen: p.entryPrice, priceNow: p.close, pricedOn: newYorkDate(p.closeTime) }));
  }
  for (const o of r.gold?.orders ?? []) {
    if (o.side === "buy") waiting.push({ symbol: o.symbol, name: o.name, account: "Gold mines", picked: newYorkDate(o.placedAt), upTo: null });
  }

  for (const { account, journal } of r.journals) {
    for (const p of journal.positions) {
      if (p.status === "pending") waiting.push({ symbol: p.symbol, name: stock(p.symbol), account, picked: p.context.scanDate, upTo: p.maxEntry });
      if (p.status === "open" && p.entryPrice !== null && p.entryTime !== null) {
        paper.push(line({ symbol: p.symbol, name: stock(p.symbol), kind: "stock", account, bought: newYorkDate(p.entryTime), shares: p.shares, priceThen: p.entryPrice, priceNow: p.markPrice, pricedOn: dayOrNull(p.markTime) }));
      }
    }
  }

  if (r.crypto !== null) {
    for (const def of STRATEGIES) {
      const a = r.crypto.paper.accounts[paperKey(def.id, def.group === "altcoin" && r.crypto.useSwitch)];
      if (a === undefined) continue;
      // "Bitcoin 5: momentum" is "Bitcoin 5" for short, as on the Crypto side.
      const account = def.name.split(":")[0] as string;
      for (const p of a.positions) {
        paper.push(line({ symbol: p.symbol, name: coin(p.symbol), kind: "coin", account, bought: dayText(p.enteredDay), shares: null, priceThen: p.entryPrice, priceNow: p.lastPrice, pricedOn: dayText(a.day) }));
      }
      for (const b of a.buys) waiting.push({ symbol: b.symbol, name: coin(b.symbol), account, picked: dayText(a.day), upTo: null });
    }
  }

  return { mine: newest(mine, (l) => l.bought), paper: newest(paper, (l) => l.bought), waiting: newest(waiting, (l) => l.picked) };
}
