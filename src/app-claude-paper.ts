/**
 * Runs Claude's own paper account: reads prices, applies the rules in src/journal/claude-paper.ts
 * and saves the result. It also prints what Claude chooses from. It never writes to the hub's
 * other records, asks no AI by itself and places no orders.
 */

import { loadTrendReviews } from "./app-trends.ts";
import type { AppConfig } from "./config.ts";
import { closedBars, dayNumber, dayText } from "./core/coin-history.ts";
import type { CryptoData } from "./data/crypto.ts";
import type { TradingViewProvider } from "./data/tradingview.ts";
import { type AssetMarket, buyForClaude, checkClaudePaper, type ClaudePaper, type IndexPrices, kindOf, notePoint, openClaudePaper, sellForClaude } from "./journal/claude-paper.ts";
import { marketState, newYorkDate, runScan, type ScanResult } from "./pipeline/scan.ts";
import { evaluateTrends, runTrendScan, type TrendView } from "./pipeline/trends.ts";
import { emptyPortfolio, realPortfolioState } from "./portfolio/portfolio.ts";
import { paths, readJson, writeJsonAtomic } from "./store/files.ts";

const SPY = "AMEX:SPY";
const BITCOIN = "COIN:BTC";
/** Enough finished days for the 200-day averages. */
const BARS = 260;

export interface Sources {
  stocks: Pick<TradingViewProvider, "quotes" | "history">;
  coins: Pick<CryptoData, "coinCandles">;
}

export type Decision = { action: "buy"; symbol: string; why: string; plan: string; sources: string[] } | { action: "sell"; symbol: string; why: string };

export const loadClaudePaper = (): ClaudePaper | null => readJson<ClaudePaper | null>(paths.claudePaper, null);

/** Prices of one stock or coin; throws when they cannot be read or do not fit together. */
async function marketOf(symbol: string, sources: Sources, now: number): Promise<AssetMarket> {
  if (kindOf(symbol) === "coin") {
    const candles = await sources.coins.coinCandles(symbol.slice("COIN:".length), BARS);
    const running = candles.find((b) => dayNumber(b.time) === dayNumber(now));
    if (running === undefined) throw new Error(`${symbol}: Binance has no price for it today`);
    const bars = closedBars(candles, now).map((b) => ({ ...b, day: dayText(dayNumber(b.time)) }));
    return { quote: { name: null, price: running.close, day: dayText(dayNumber(now)), open: running.open, low: running.low, trading: true }, bars };
  }
  const [quotes, history] = await Promise.all([sources.stocks.quotes([symbol]), sources.stocks.history(symbol, BARS)]);
  const q = quotes.get(symbol);
  if (q === undefined) throw new Error(`${symbol}: TradingView does not know it; write it like NASDAQ:NVDA`);
  const day = newYorkDate(q.time);
  return { quote: { name: q.name, price: q.price, day, open: q.open, low: q.low, trading: q.trading && day === newYorkDate(now) }, bars: history.map((b) => ({ ...b, day: newYorkDate(b.time) })) };
}

async function marketsOf(symbols: readonly string[], sources: Sources, now: number, problems: string[]): Promise<Map<string, AssetMarket>> {
  const out = new Map<string, AssetMarket>();
  await Promise.all([...new Set(symbols)].map(async (symbol) => {
    try {
      out.set(symbol, await marketOf(symbol, sources, now));
    } catch (error) {
      problems.push(error instanceof Error ? error.message : String(error));
    }
  }));
  return out;
}

const need = (markets: ReadonlyMap<string, AssetMarket>, symbol: string): AssetMarket => {
  const m = markets.get(symbol);
  if (m === undefined) throw new Error(`${symbol} is needed to compare with, and its price could not be read`);
  return m;
};

export interface MarketMood {
  /** Below its own 200-day average at the last close: purchases risk less. */
  stocksWeak: boolean;
  coinsWeak: boolean;
  stocksOpen: boolean;
}

function moodOf(markets: ReadonlyMap<string, AssetMarket>, config: AppConfig): MarketMood {
  const below = (symbol: string): boolean => marketState(symbol, need(markets, symbol).bars, config.regime.smaPeriod).pctFromSma < 0;
  return { stocksWeak: below(SPY), coinsWeak: below(BITCOIN), stocksOpen: need(markets, SPY).quote.trading };
}

const indexPrices = (markets: ReadonlyMap<string, AssetMarket>): IndexPrices => ({ spy: need(markets, SPY).quote.price, btc: need(markets, BITCOIN).quote.price });

export interface RunResult {
  paper: ClaudePaper;
  mood: MarketMood;
  events: string[];
  problems: string[];
}

export async function startClaudePaper(sources: Sources, config: AppConfig, now: number): Promise<RunResult> {
  if (loadClaudePaper() !== null) throw new Error("the paper account already exists; it is never started over");
  const markets = await marketsOf([SPY, BITCOIN], sources, now, []);
  const mood = moodOf(markets, config);
  if (!mood.stocksOpen) throw new Error("start it while the US market is open, so everything is compared from the same moment");
  const paper = openClaudePaper(indexPrices(markets), config.claudePaper, now);
  writeJsonAtomic(paths.claudePaper, paper);
  return { paper, mood, events: [], problems: [] };
}

/** Looks at prices and stops, then carries out the decisions: sales first, so their money can be used. One refused decision does not stop the others. */
export async function runClaudePaper(sources: Sources, config: AppConfig, decisions: readonly Decision[], now: number): Promise<RunResult> {
  const saved = loadClaudePaper();
  if (saved === null) throw new Error("there is no paper account yet; start it first");
  const problems: string[] = [];
  const markets = await marketsOf([SPY, BITCOIN, ...saved.holdings.map((h) => h.symbol), ...decisions.map((d) => d.symbol)], sources, now, problems);
  const mood = moodOf(markets, config);
  const { claudePaper: rules, costs } = config;
  const checked = checkClaudePaper(saved, markets, rules, costs, now);
  let paper = checked.paper;
  const events = [...checked.events];
  for (const d of [...decisions].sort((a, b) => Number(a.action === "buy") - Number(b.action === "buy"))) {
    try {
      const m = markets.get(d.symbol);
      if (m === undefined) throw new Error("its price could not be read");
      if (d.action === "sell") {
        paper = sellForClaude(paper, d.symbol, d.why, m, rules, costs, now);
        events.push(`${d.symbol}: sold at ${m.quote.price}`);
      } else {
        paper = buyForClaude(paper, d, m, (kindOf(d.symbol) === "coin" ? mood.coinsWeak : mood.stocksWeak) ? config.regime.defensiveRiskMultiplier : 1, rules, costs, now);
        events.push(`${d.symbol}: bought at ${m.quote.price}`);
      }
    } catch (error) {
      problems.push(`${d.symbol}: ${d.action} refused, ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  paper = notePoint(paper, indexPrices(markets), now);
  writeJsonAtomic(paths.claudePaper, paper);
  return { paper, mood, events, problems };
}

export interface Choices {
  momentum: ScanResult;
  dip: ScanResult;
  trends: TrendView;
  problems: string[];
}

/** Fresh lists to choose from, by the hub's own rules. Nothing is saved: the hub's lists and records stay as the owner left them. */
export async function lookForClaude(provider: TradingViewProvider, config: AppConfig): Promise<Choices> {
  const quiet = (): void => {};
  const empty = (equity: number) => () => realPortfolioState(emptyPortfolio(equity));
  const scan = (strategy: "momentum" | "dip"): Promise<ScanResult> =>
    runScan(config, { provider, jev: null, portfolio: empty(config.claudePaper.startingCash), articleCache: new Map(), log: quiet }, strategy);
  const momentum = await scan("momentum");
  const dip = await scan("dip");
  const { scan: trends } = await runTrendScan(config, { provider, positions: [], log: quiet });
  return { momentum, dip, trends: evaluateTrends(trends, loadTrendReviews(), emptyPortfolio(config.trends.equity), config, Date.now()), problems: trends.problems };
}
