/**
 * Data contracts between providers and the engine.
 *
 * Every field that a provider may not supply is `number | null`, never `0` or
 * `undefined`. A missing growth estimate must be distinguishable from a growth
 * estimate of zero, because the hard filters fail closed on missing data.
 */

import type { CoinBar } from "../core/coin-history.ts";
import type { Bar } from "../core/indicators.ts";
import type { Query } from "../core/search.ts";

export interface Fundamentals {
  symbol: string;
  /** Exchange-qualified identifier as the provider knows it, e.g. "NASDAQ:AMD". */
  providerSymbol: string;
  /** International Securities Identification Number; how a broker's symbol is matched to the stock. */
  isin: string | null;
  name: string | null;
  exchange: string | null;
  sector: string | null;
  industry: string | null;

  price: number | null;
  marketCap: number | null;
  /** Average daily share volume over roughly three months. */
  avgVolume: number | null;

  /**
   * Forward EPS growth: consensus estimate for the fiscal year in progress divided by
   * the last reported fiscal year's actual, minus one, in percent.
   *
   * Both figures are on the same "street" basis (the actual is the estimate-
   * comparable figure, not GAAP diluted EPS), so the ratio compares like with like.
   * Null when the reported base is zero or negative, where percentage growth is
   * mathematically meaningless.
   *
   * This is Finviz's "EPS this Y", NOT "EPS next Y": TradingView publishes no
   * estimate beyond the current fiscal year.
   */
  epsGrowthFwdPct: number | null;
  /** Revenue analogue of {@link epsGrowthFwdPct}. */
  salesGrowthFwdPct: number | null;
  /**
   * Long-term (5-year) analyst growth rates. TradingView does not publish these;
   * they stay null unless a provider that does (e.g. Finviz) is plugged in.
   */
  epsGrowthNext5YPct: number | null;
  salesGrowthNext5YPct: number | null;
  /** Label of the last reported fiscal year the forward growth is measured from. */
  fiscalYearReported: string | null;

  // Trailing, reported figures.
  epsGrowthTtmPct: number | null;
  salesGrowthTtmPct: number | null;
  grossMarginPct: number | null;
  operatingMarginPct: number | null;
  netMarginPct: number | null;
  returnOnEquityPct: number | null;
  debtToEquity: number | null;
  freeCashFlow: number | null;

  peRatio: number | null;
  /** Price divided by the forward (current fiscal year) consensus EPS. */
  forwardPeRatio: number | null;
  pegRatio: number | null;
  /** Mean analyst price target. */
  priceTarget: number | null;

  /** Next scheduled earnings date, epoch milliseconds. */
  earningsDate: number | null;

  /**
   * TradingView's own daily indicator values, kept to cross-check this project's
   * implementations against the charting platform's numbers.
   */
  reference: { sma20: number | null; sma50: number | null; sma200: number | null; rsi14: number | null } | null;

  /** When this snapshot was taken, epoch milliseconds. */
  asOf: number;
}

/**
 * What the Trends tab needs to know about a company. Unlike `Fundamentals` it does
 * not lean on last year's profit or a year of prices, so young companies fit too.
 */
export interface CompanyFacts {
  symbol: string;
  providerSymbol: string;
  name: string | null;
  sector: string | null;
  industry: string | null;
  price: number | null;
  marketCap: number | null;
  /** Market value plus debt minus cash, in dollars. */
  enterpriseValue: number | null;
  /** Sales over the last four quarters, in dollars. */
  revenueTtm: number | null;
  /** Sales growth of the last reported quarter against the same quarter a year before, in percent. */
  salesGrowthQuarterPct: number | null;
  /** The same figure one quarter earlier, to see whether growth is speeding up. */
  salesGrowthPriorQuarterPct: number | null;
  /** Sales growth of the last four quarters against the four before, in percent. */
  salesGrowthTtmPct: number | null;
  grossMarginPct: number | null;
  operatingMarginPct: number | null;
  cash: number | null;
  /** Debt minus cash; negative when there is more cash than debt. */
  netDebt: number | null;
  freeCashFlowTtm: number | null;
  /** Growth of the share count over the last fiscal year or the last quarter alone, whichever is more, in percent: new shares dilute the old ones. */
  shareCountGrowthPct: number | null;
  /** Next and last earnings reports, epoch milliseconds. */
  earningsDate: number | null;
  lastEarningsDate: number | null;
  /** When it was first offered to the public, epoch milliseconds. */
  listedDate: number | null;
  asOf: number;
}

/** One news headline as the provider lists it. */
export interface Headline {
  /** The provider's id for the story, used to read its full text; null when it gives none. */
  id: string | null;
  title: string;
  /** Publisher name, e.g. "Reuters". */
  source: string | null;
  /** Publication time, epoch milliseconds. */
  published: number;
  /** Every exchange-qualified symbol the provider tags on the story. */
  relatedSymbols: string[];
  /** Link to the story, when the provider gives one. */
  url: string | null;
}

export interface ScreenCriteria {
  minPrice: number;
  minAvgVolume: number;
  minMarketCap: number;
  /** Require the latest close above each of these simple moving averages. */
  requireAboveSma: number[];
  /** Cap on rows returned by the provider. */
  limit: number;
}

/**
 * Source of market data.
 *
 * The pipeline talks only to this interface. That is deliberate: the TradingView
 * library this project uses is an unofficial client that emulates browser sessions
 * and is expected to break when TradingView changes its protocol. When it does,
 * only one file needs replacing.
 */
/** Where the Trends tab gets its companies' figures. */
export interface CompanyDataProvider {
  /** What the tab needs on specific companies; symbols the provider does not know are left out. */
  companies(providerSymbols: string[]): Promise<CompanyFacts[]>;
}

/** What a fast grower outside the themes needs to be listed in the daily report. */
export interface GrowthCriteria {
  minGrowthPct: number;
  minRevenueTtm: number;
  minMarketCap: number;
  minGrossMarginPct: number;
}

/** Finds growing companies nobody has put in a theme yet. */
export interface GrowthSearchProvider {
  /** US-listed companies above their 200-day average that meet the criteria, the biggest first. */
  fastGrowers(criteria: GrowthCriteria): Promise<CompanyFacts[]>;
}

/** What the Gold mines search needs on top of a company's figures. */
export interface SmallCompanyFacts extends CompanyFacts {
  totalAssets: number | null;
  /** Average dollars traded per day over about 90 days. */
  avgDollarVolume: number | null;
  sma200: number | null;
  /** Price change over the last year, in percent. */
  yearReturnPct: number | null;
}

/** The size a company must have to be read at all; everything else is judged in the engine, where it is tested. */
export interface SmallCompanyCriteria {
  minMarketCap: number;
  maxMarketCap: number;
  minRevenueTtm: number;
}

export interface SmallCompanySearch {
  companies: SmallCompanyFacts[];
  /** How many the provider says there are; more than `companies` when its limit cut the list. */
  found: number;
  /** The market index's own price change over the last year, in percent. */
  indexYearPct: number | null;
}

/** Finds the smaller US-listed companies. */
export interface SmallCompanyProvider {
  smallCompanies(criteria: SmallCompanyCriteria, index: string): Promise<SmallCompanySearch>;
}

/** One day's closing price of something that trades without a volume, such as a currency or an interest rate. */
export interface ClosePoint {
  /** The session the price belongs to, YYYY-MM-DD. */
  date: string;
  close: number;
}

export interface CloseProvider {
  /** Daily closes, oldest first, without the session in progress. "dividends" adds paid dividends back. */
  closes(providerSymbol: string, days: number, adjustment?: "splits" | "dividends"): Promise<ClosePoint[]>;
}

export interface MarketDataProvider {
  readonly name: string;
  /** Broad screen against liquidity and trend criteria, returning fundamentals. */
  screen(criteria: ScreenCriteria): Promise<Fundamentals[]>;
  /** Fundamentals for specific symbols. */
  fundamentals(providerSymbols: string[]): Promise<Fundamentals[]>;
  /** Fundamentals of the US-listed stocks with these ISINs; unknown ones are left out. */
  fundamentalsByIsin(isins: string[]): Promise<Fundamentals[]>;
  /**
   * Completed daily bars, oldest first. The in-progress session bar is excluded:
   * relative volume on a half-finished day reads as a collapse in interest.
   */
  history(providerSymbol: string, bars: number): Promise<Bar[]>;
  /** Recent headlines tagged with the symbol, newest first. */
  headlines(providerSymbol: string): Promise<Headline[]>;
  /** The full text of a story as plain paragraphs, or null when the provider has none. */
  articleText(headline: Headline): Promise<string | null>;
  /** Releases sockets and sessions. Always call it; the client keeps a WebSocket open. */
  close(): Promise<void>;
}

export type { Bar };

/** One coin as the market list knows it, all exchanges together. */
export interface CoinListing {
  symbol: string;
  name: string;
  price: number | null;
  /** Value of all coins in circulation, in dollars. */
  marketCap: number | null;
  /** Dollars traded in the last 24 hours. */
  dollarVolume: number | null;
  categories: string[];
}

export interface LivePrice {
  price: number;
  /** Change over the last 24 hours, in percent. */
  dayPct: number;
}

/** The whole crypto market in a few numbers; null when the source did not give one. */
export interface CryptoMarketNumbers {
  /** Value of all coins, and of all without Bitcoin and Ethereum, in dollars. */
  total: number | null;
  totalMonthPct: number | null;
  altcoins: number | null;
  altcoinsMonthPct: number | null;
  /** Bitcoin's share of the whole market, in percent, and its change over a month in percentage points. */
  bitcoinShare: number | null;
  bitcoinShareMonthPoints: number | null;
}

/** The Fear and Greed index: 0 is extreme fear, 100 extreme greed. */
export interface CryptoMood {
  value: number;
  label: string;
}

export interface CryptoDataProvider {
  coinListings(minMarketCap: number): Promise<CoinListing[]>;
  /** Every coin with a USDT pair on Binance's spot market, and whether it still trades. */
  usdtPairs(): Promise<Map<string, boolean>>;
  /** Daily candles, oldest first, the running day included. The last `count`, or everything when it is null. */
  coinCandles(symbol: string, count: number | null): Promise<CoinBar[]>;
  /** Of the given coins, or of every pair when it is null. An unknown coin makes the whole request fail. */
  livePrices(symbols: readonly string[] | null): Promise<Map<string, LivePrice>>;
  marketNumbers(): Promise<CryptoMarketNumbers>;
  mood(): Promise<CryptoMood>;
  /** Headlines whose `relatedSymbols` are the coins' short names, such as BTC. */
  cryptoNews(): Promise<Headline[]>;
}

/** A US-listed company found by name; everything else about it stays unread. */
export interface FoundStock {
  symbol: string;
  /** With its exchange, such as NYSE:KO. */
  providerSymbol: string;
  name: string;
  exchange: string;
}

export interface FoundCoin {
  symbol: string;
  /** The data source's own code for it, such as CRYPTO:KASUSD. */
  providerSymbol: string;
  name: string;
  price: number | null;
}

/** Looks up stocks and coins by a few typed letters. Only those letters are sent. */
export interface NameSearchProvider {
  /** The biggest first, the over-the-counter market last. */
  stocks(query: Query): Promise<FoundStock[]>;
  /** The biggest first; of several coins with one short name only the biggest. */
  coins(query: Query): Promise<FoundCoin[]>;
  /** The price of every coin that trades against USDT on Binance's spot market now. */
  usdtPrices(): Promise<Map<string, number>>;
}
