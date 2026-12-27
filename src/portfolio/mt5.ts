/**
 * The owner's MetaTrader 5 account as the engine sees it: positions matched to
 * stocks, their risk and value in dollars, and live alerts.
 *
 * When MT5 is switched on, this replaces the hand-entered positions: the broker's
 * record is the truth about what is held. Pure functions; the bridge process and
 * the files live in data/mt5.ts and app.ts.
 */

import type { AppConfig } from "../config.ts";
import type { Mt5Order, Mt5Position, Mt5Snapshot } from "../data/mt5.ts";
import type { Fundamentals } from "../data/types.ts";
import { type BrokerIndex, tickerLike } from "../engine/broker.ts";
import type { PortfolioState } from "../engine/decision.ts";

const DAY = 86_400_000;

export interface Holding {
  position: Mt5Position;
  /** The stock behind the position, when it is a share the data provider knows. */
  stock: Fundamentals | null;
  /** Shares count toward the position limits; other instruments only toward risk. */
  isShare: boolean;
}

/** Matches each position to a stock among `known`, by ISIN first. */
export function identifyHoldings(snapshot: Mt5Snapshot, known: readonly Fundamentals[], index: BrokerIndex | null): Holding[] {
  const byIsin = new Map(known.flatMap((f) => (f.isin === null ? [] : [[f.isin, f] as const])));
  const byTicker = new Map(known.map((f) => [f.symbol.toUpperCase(), f] as const));
  return snapshot.positions.map((position) => {
    const isShare = position.isin !== null || (index?.names.has(position.symbol) ?? false);
    const stock =
      (position.isin === null ? undefined : byIsin.get(position.isin)) ??
      (isShare && position.isin === null ? byTicker.get(tickerLike(position.symbol)) : undefined) ??
      null;
    return { position, stock, isShare };
  });
}

/** US dollars per unit of the account currency. Sizing is in dollars, so without it nothing can be sized. */
export function usdRate(snapshot: Mt5Snapshot): number {
  const rate = snapshot.usdPerUnit;
  if (rate === null || !(rate > 0)) {
    const ccy = snapshot.account.currency;
    throw new Error(`cannot convert ${ccy} to dollars: the broker quotes no ${ccy}/USD rate`);
  }
  return rate;
}

/**
 * The risk a position was opened with, in account currency: the loss from the
 * entry price to the stop. A position without a stop has no limit on its loss,
 * so it counts at the widest stop the rules allow, never at zero.
 */
export function riskAtEntry(p: Mt5Position, config: AppConfig): number {
  if (p.sl !== null && p.riskAtEntry !== null) return p.riskAtEntry;
  if (p.value === null) throw new Error(`cannot measure the risk of ${p.symbol}: MT5 did not value it`);
  return p.value * (config.risk.maxStopPct / 100);
}

/** What the decisions size against when MT5 is on: the broker's positions and equity, in dollars. */
export function mt5PortfolioState(snapshot: Mt5Snapshot, holdings: readonly Holding[], config: AppConfig): PortfolioState {
  const rate = usdRate(snapshot);
  // Open gains never enlarge new trades; open losses do shrink them.
  const equity = Math.min(snapshot.account.balance, snapshot.account.equity) * rate;
  if (!(equity > 0)) throw new Error("the MT5 account has no equity to size trades against");
  let risk = 0;
  let notional = 0;
  for (const { position } of holdings) {
    if (position.value === null) throw new Error(`cannot measure ${position.symbol}: MT5 did not value it`);
    risk += riskAtEntry(position, config) * rate;
    notional += position.value * rate;
  }
  const shares = holdings.filter((h) => h.isShare);
  const count = (key: (f: Fundamentals) => string | null): Map<string, number> => {
    const counts = new Map<string, number>();
    for (const h of shares) {
      const k = h.stock === null ? null : key(h.stock);
      if (k !== null) counts.set(k, (counts.get(k) ?? 0) + 1);
    }
    return counts;
  };
  return {
    equity,
    currentHeatPct: (risk / equity) * 100,
    openPositions: shares.length,
    heldSymbols: new Set(shares.flatMap((h) => (h.stock === null ? [] : [h.stock.symbol]))),
    openNotional: notional,
    industryCounts: count((f) => f.industry),
    sectorCounts: count((f) => f.sector),
    freeMarginUsd: snapshot.account.freeMargin * rate,
  };
}

// --------------------------------------------------------------------------
// Live view and alerts
// --------------------------------------------------------------------------

/** What the latest scan knows about a held stock, for the chart-based alerts. */
export interface StockContext {
  /** New York date of the completed session the numbers describe. */
  asOfDate: string;
  close: number;
  smaMid: number;
  smaMidPeriod: number;
  atr: number;
  earningsDate: number | null;
  /** Red-flag events Jev found in the headlines, in plain language. */
  newsFlags: string[];
}

export interface LiveAlert {
  level: "danger" | "warn" | "info";
  text: string;
}

export interface HoldingView {
  ticket: number;
  symbol: string;
  /** The exchange ticker, when the position is a share this app has matched. */
  ticker: string | null;
  name: string | null;
  isShare: boolean;
  side: "buy" | "sell";
  volume: number;
  priceOpen: number;
  priceCurrent: number;
  sl: number | null;
  tp: number | null;
  /** Open profit including financing so far, account currency. */
  result: number;
  swap: number;
  /** Profit in units of the risk the trade was opened with; null without a stop. */
  r: number | null;
  riskAtEntryPct: number;
  sessionsHeld: number;
  openTime: number;
  alerts: LiveAlert[];
}

export interface AccountView {
  time: number;
  server: string;
  company: string;
  mode: Mt5Snapshot["account"]["mode"];
  /** Only the last three digits, so a screenshot never shows the whole login. */
  login: string;
  currency: string;
  balance: number;
  equity: number;
  freeMargin: number;
  marginLevel: number | null;
  leverage: number;
  usdPerUnit: number | null;
  /** The dollar equity decisions size against. */
  sizingEquityUsd: number | null;
  heatPct: number | null;
  /** False when logged in with the read-only investor password. */
  tradeAllowed: boolean;
  algoTrading: boolean;
  connectedToBroker: boolean;
  positions: HoldingView[];
  orders: Mt5Order[];
}

const NY_DATE = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" });

/** Weekday sessions from the open date to today inclusive, on the New York calendar; holidays are not known. */
export function sessionsBetween(openTime: number, now: number): number {
  const first = Date.parse(`${NY_DATE.format(openTime)}T12:00:00Z`);
  const last = Date.parse(`${NY_DATE.format(now)}T12:00:00Z`);
  let sessions = 0;
  for (let t = first; t <= last; t += DAY) {
    const weekday = new Date(t).getUTCDay();
    if (weekday !== 0 && weekday !== 6) sessions += 1;
  }
  return sessions;
}

export function alertsFor(
  h: Holding,
  context: StockContext | null,
  riskPct: number,
  config: AppConfig,
  now: number,
): LiveAlert[] {
  const p = h.position;
  const alerts: LiveAlert[] = [];
  const buy = p.side === "buy";
  const toStop = p.sl === null ? null : buy ? p.priceCurrent - p.sl : p.sl - p.priceCurrent;
  const toTarget = p.tp === null ? null : buy ? p.tp - p.priceCurrent : p.priceCurrent - p.tp;
  // "Near" is part of a daily range when the scan measured one; without one, 1% of a
  // share's price. Other instruments move too differently for a fixed percentage.
  const near = context !== null ? context.atr * config.mt5.nearLevelAtr : h.isShare ? p.priceCurrent * 0.01 : null;

  if (p.sl === null) {
    alerts.push({ level: "danger", text: "No stop loss: the loss on this position is not limited" });
  } else if (toStop !== null && toStop <= 0) {
    alerts.push({ level: "danger", text: "Price is through the stop; the broker should be closing it" });
  } else if (toStop !== null && near !== null && toStop <= near) {
    alerts.push({ level: "warn", text: `Close to the stop: ${((toStop / p.priceCurrent) * 100).toFixed(1)}% away` });
  }
  if (toTarget !== null && near !== null && toTarget <= near) {
    alerts.push({ level: "info", text: toTarget <= 0 ? "At or past the target" : `Close to the target: ${((toTarget / p.priceCurrent) * 100).toFixed(1)}% away` });
  }
  if (riskPct > config.risk.riskPerTradePct * config.mt5.oversizeAlertMultiple) {
    alerts.push({
      level: "warn",
      text: `Opened with ${riskPct.toFixed(1)}% of the account at risk; the plan allows ${config.risk.riskPerTradePct}%`,
    });
  }
  if (!h.isShare) return alerts;

  const sessions = sessionsBetween(p.openTime, now);
  if (sessions >= config.journal.maxHoldingDays) {
    alerts.push({ level: "warn", text: `Held about ${sessions} sessions; the plan's time limit is ${config.journal.maxHoldingDays}` });
  }
  if (context === null) {
    alerts.push({ level: "info", text: "Not in today's scan, so no chart or news checks for it" });
    return alerts;
  }
  if (context.close < context.smaMid) {
    alerts.push({ level: "warn", text: `Closed below its ${context.smaMidPeriod}-day average on ${context.asOfDate}: the uptrend is in question` });
  }
  if (context.earningsDate !== null) {
    const days = Math.ceil((context.earningsDate - now) / DAY);
    if (days >= 0 && days <= config.mt5.earningsWarningDays) {
      alerts.push({ level: "warn", text: `Earnings in ${days} day${days === 1 ? "" : "s"} (${NY_DATE.format(context.earningsDate)})` });
    }
  }
  for (const flag of context.newsFlags) alerts.push({ level: "warn", text: `Recent news reports ${flag}` });
  return alerts;
}

export function accountView(
  snapshot: Mt5Snapshot,
  holdings: readonly Holding[],
  contextFor: (ticker: string) => StockContext | null,
  config: AppConfig,
  now: number,
): AccountView {
  const a = snapshot.account;
  const rate = snapshot.usdPerUnit !== null && snapshot.usdPerUnit > 0 ? snapshot.usdPerUnit : null;
  const sizingEquity = Math.min(a.balance, a.equity);
  const positions = holdings.map((h): HoldingView => {
    const p = h.position;
    let risk: number | null;
    try {
      risk = riskAtEntry(p, config);
    } catch {
      risk = null;
    }
    const riskPct = risk === null || sizingEquity <= 0 ? 0 : (risk / sizingEquity) * 100;
    const context = h.stock === null ? null : contextFor(h.stock.symbol);
    const result = p.profit + p.swap;
    const alerts = alertsFor(h, context, riskPct, config, now);
    if (risk === null) alerts.unshift({ level: "danger", text: "MT5 could not value this position, so its risk is unknown" });
    return {
      ticket: p.ticket,
      symbol: p.symbol,
      ticker: h.stock?.symbol ?? null,
      name: h.stock?.name ?? p.description,
      isShare: h.isShare,
      side: p.side,
      volume: p.volume,
      priceOpen: p.priceOpen,
      priceCurrent: p.priceCurrent,
      sl: p.sl,
      tp: p.tp,
      result,
      swap: p.swap,
      r: p.sl !== null && p.riskAtEntry !== null && p.riskAtEntry > 0 ? result / p.riskAtEntry : null,
      riskAtEntryPct: riskPct,
      sessionsHeld: sessionsBetween(p.openTime, now),
      openTime: p.openTime,
      alerts,
    };
  });
  let heatPct: number | null = null;
  try {
    heatPct = rate === null ? null : mt5PortfolioState(snapshot, holdings, config).currentHeatPct;
  } catch {
    heatPct = null;
  }
  return {
    time: snapshot.time,
    server: a.server,
    company: a.company,
    mode: a.mode,
    login: `***${String(a.login).slice(-3)}`,
    currency: a.currency,
    balance: a.balance,
    equity: a.equity,
    freeMargin: a.freeMargin,
    marginLevel: a.marginLevel,
    leverage: a.leverage,
    usdPerUnit: rate,
    sizingEquityUsd: rate === null ? null : sizingEquity * rate,
    heatPct,
    tradeAllowed: a.tradeAllowed,
    algoTrading: snapshot.terminal.algoTrading,
    connectedToBroker: snapshot.terminal.connected,
    positions,
    orders: snapshot.orders,
  };
}
