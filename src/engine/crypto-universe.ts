/**
 * Which coins the altcoin strategies may buy, and which candles can be trusted.
 *
 * The filters are the ones the strategies were written with: a USDT pair on the spot
 * market, a minimum size and trading volume, a year of history, no stablecoins, leveraged
 * or wrapped tokens, and nothing whose data does not add up. Unknown fails.
 */

import type { CryptoConfig } from "../config.ts";
import { type CoinBar, CoinHistory, dayNumber, dayText } from "../core/coin-history.ts";
import type { CoinListing } from "../data/types.ts";

/** Dollars, other money, gold and copies of other coins: they have no trend of their own to follow. */
const NOT_COINS = new Set(
  "USDT USDC BUSD TUSD USDP PAX DAI FDUSD SUSD UST USTC USDS USDSOLD USDSB USDE USD1 USDD USDG PYUSD RLUSD BFUSD RWUSD XUSD KGST U EUR EURI AEUR EURC GBP AUD BKRW TRY BRL PAXG XAUT XAUM WBTC WBETH WETH WEETH CBBTC BETH BNSOL STETH WSTETH".split(" "),
);
/** Such as BTCUP, ETHDOWN and XRPBULL. JUP and SYRUP are ordinary coins. */
const LEVERAGED = /^(?:[A-Z0-9]{2,}(?:DOWN|BULL|BEAR)|(?:BTC|ETH|ADA|LINK|BNB|XTZ|EOS|TRX|XRP|DOT|LTC|UNI|SXP|FIL|YFI|BCH|AAVE|SUSHI|XLM|1INCH)UP|BULL|BEAR)$/;
const EXCLUDED_CATEGORY = /stablecoin|wrapped|liquid-stak|leverag|tokenized|bridged|asset-backed/;

export const isOrdinaryCoin = (symbol: string): boolean => !NOT_COINS.has(symbol) && !LEVERAGED.test(symbol);

export interface UniverseStep {
  step: string;
  left: number;
}

export interface Universe {
  passing: CoinListing[];
  steps: UniverseStep[];
  /** Why a coin did not pass, by symbol. */
  refused: Map<string, string>;
}

const millions = (x: number): string => (x >= 1e9 ? `$${(x / 1e9).toFixed(1)} billion` : `$${(x / 1e6).toFixed(1)} million`);

/** Everything that can be judged before the candles are read. `prices` are Binance's own, for coins trading against USDT there. */
export function selectCoins(listings: readonly CoinListing[], prices: ReadonlyMap<string, number>, config: CryptoConfig): Universe {
  const refused = new Map<string, string>();
  // Two coins can share a ticker; the bigger one comes first and the price check below settles it.
  const bySize = [...listings].sort((a, b) => (b.marketCap ?? 0) - (a.marketCap ?? 0));
  let left = bySize.filter((c, i) => bySize.findIndex((x) => x.symbol === c.symbol) === i);
  const steps: UniverseStep[] = [{ step: "coins known", left: left.length }];
  const keep = (step: string, reason: (c: CoinListing) => string | null): void => {
    left = left.filter((c) => {
      const why = reason(c);
      if (why !== null) refused.set(c.symbol, why);
      return why === null;
    });
    steps.push({ step, left: left.length });
  };
  keep(`worth over ${millions(config.minMarketCap)}`, (c) => (c.marketCap === null ? "its total value is unknown" : c.marketCap > config.minMarketCap ? null : `it is worth ${millions(c.marketCap)} in total`));
  keep(`over ${millions(config.minDollarVolume)} traded a day`, (c) => (c.dollarVolume === null ? "its trading volume is unknown" : c.dollarVolume > config.minDollarVolume ? null : `only ${millions(c.dollarVolume)} of it was traded in 24 hours`));
  keep("not a stablecoin, leveraged or wrapped", (c) => (isOrdinaryCoin(c.symbol) && !c.categories.some((k) => EXCLUDED_CATEGORY.test(k)) ? null : "it follows the price of something else"));
  keep("trades against USDT on Binance", (c) => (prices.has(c.symbol) ? null : "it has no USDT pair on Binance's spot market"));
  keep("both sources agree on the price", (c) => {
    const own = prices.get(c.symbol) as number;
    if (c.price === null || c.price <= 0 || own <= 0) return "its price is unknown";
    return Math.abs(own / c.price - 1) * 100 <= config.maxPriceGapPct ? null : "two sources give different prices for it, so its data is not reliable";
  });
  return { passing: left, steps, refused };
}

/** Why a coin's candles cannot be used for the close of `day`, or null when they can. */
export function historyProblem(coin: CoinHistory | undefined, day: number, minDays: number): string | null {
  if (coin === undefined) return "its past prices could not be read";
  if (coin.at(day) < 0) return `it has no price for ${dayText(day)}`;
  const days = coin.at(day) + 1;
  if (days < minDays) return `it has only ${days} days of history`;
  // Averages over a stretch with holes describe something else than their name says.
  let missing = 0;
  for (let d = Math.max(coin.firstDay, day - 200); d <= day; d++) if (coin.at(d) < 0) missing++;
  return missing > 2 ? `${missing} of its last 200 days are missing` : null;
}

/** Coins that came back with other units after a pause: 1000 old ones became 1 new one, or the like. New price = old price × factor. */
const REDENOMINATED: Readonly<Record<string, number>> = { COCOS: 1000, DREP: 100, SUN: 0.001, STRAX: 0.1, BTCST: 0.1, QUICK: 0.001, VIDT: 0.1, BNX: 0.01 };
const BREAK_FACTOR = 5;

/**
 * Turns raw candles into histories that mean one coin each. When trading paused and the
 * price came back several times higher or lower, the old candles are converted for the
 * known unit changes above; otherwise it is a different coin under the same ticker (LUNA
 * in 2022) and the older part becomes a history of its own. The newest part keeps the name.
 */
export function historiesOf(symbol: string, bars: readonly CoinBar[]): CoinHistory[] {
  let parts: CoinBar[][] = [[]];
  for (const bar of bars) {
    const part = parts[parts.length - 1] as CoinBar[];
    const before = part[part.length - 1];
    if (before !== undefined && dayNumber(bar.time) - dayNumber(before.time) > 1) {
      const jump = bar.open / before.close;
      if (jump >= BREAK_FACTOR || jump <= 1 / BREAK_FACTOR) {
        const factor = REDENOMINATED[symbol];
        if (factor !== undefined && Math.abs(Math.log(jump / factor)) < Math.log(2)) {
          parts = parts.map((p) => p.map((b) => ({ ...b, open: b.open * factor, high: b.high * factor, low: b.low * factor, close: b.close * factor, volume: b.volume / factor })));
        } else {
          parts.push([]);
        }
      }
    }
    (parts[parts.length - 1] as CoinBar[]).push(bar);
  }
  const used = parts.filter((p) => p.length > 0);
  return used.map((p, i) => new CoinHistory(i === used.length - 1 ? symbol : `${symbol} (old${used.length > 2 ? ` ${i + 1}` : ""})`, p));
}
