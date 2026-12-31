import { fingerprint } from "./core/math.ts";
import { AI_EFFORTS, AI_NAMES, type AiEffort, type AiName } from "./data/ai.ts";

/**
 * Every tunable number in the system, in one place.
 *
 * Thresholds that decide pass/fail, sizing and ranking live here. The fixed
 * breakpoints that shape each individual score (e.g. "2 ATR is the ideal pullback
 * depth") sit next to the factor they shape in engine/technical.ts.
 *
 * The hard filters reproduce the Finviz growth-momentum screen this project started
 * from; everything below them is scoring, which ranks rather than rejects.
 */

export interface HardFilterConfig {
  minPrice: number;
  /** Minimum average daily volume in shares. */
  minAvgVolume: number;
  /** Minimum average daily dollar volume; the real liquidity constraint. */
  minAvgDollarVolume: number;
  minMarketCap: number;
  /**
   * Growth thresholds in percent. `null` disables the gate entirely; that is how a
   * rule the data source cannot evaluate is switched off, rather than letting it
   * fail every name or silently pass every name.
   */
  minEpsGrowthFwdPct: number | null;
  minSalesGrowthFwdPct: number | null;
  minEpsGrowthNext5YPct: number | null;
  minSalesGrowthNext5YPct: number | null;
  /** Require price above each of these simple moving averages. */
  requireAboveSma: number[];
  /** Reject anything with earnings inside this many days; a coin flip is not a setup. */
  minDaysToEarnings: number;
}

export interface ScoreWeights {
  trend: number;
  relativeStrength: number;
  momentum: number;
  volume: number;
  setup: number;
  volatilityFit: number;
}

export interface TechnicalConfig {
  weights: ScoreWeights;
  smaPeriods: { fast: number; mid: number; slow: number };
  rsiPeriod: number;
  atrPeriod: number;
  relativeVolumePeriod: number;
  /** Lookback for relative strength and momentum, in trading days. */
  momentumLookback: number;
  shortMomentumLookback: number;
  /** Symbol the relative-strength comparison is measured against. */
  benchmark: string;
  /** Ideal average daily range (ATR) band, in percent of price. Outside it the fit score decays. */
  idealAtrPctRange: [number, number];
  /** Distance above the fast SMA, in ATR units, past which a name counts as extended. */
  overextendedAtr: number;
  pivotLeft: number;
  pivotRight: number;
}

export interface RiskConfig {
  /**
   * Account value before the trades recorded in the dashboard; their profit and
   * loss is added on top. Change it after deposits or withdrawals.
   */
  equity: number;
  /** Buying power per unit of equity: 1 cash account, 2 typical US margin account. */
  leverage: number;
  riskPerTradePct: number;
  maxPositionPct: number;
  maxPortfolioHeatPct: number;
  maxOpenPositions: number;
  /**
   * Correlated names are one bet, not several. Three refiners stop out together
   * when refining margins crack, so the heat cap alone overstates diversification.
   */
  maxPositionsPerIndustry: number;
  maxPositionsPerSector: number;
  maxAdvParticipationPct: number;
  stopAtrMultiple: number;
  structureBufferAtr: number;
  minStopPct: number;
  maxStopPct: number;
  /** R multiples for the first and second profit targets. */
  targetR: [number, number];
  /** Reject any candidate whose first target is worth less than this many R. */
  minRewardToRisk: number;
}

export interface CostConfig {
  /** Commission per share, in account currency. */
  commissionPerShare: number;
  /** Minimum commission per order. */
  minCommission: number;
  /**
   * Assumed slippage per side, in percent of price. Backtests that leave this at
   * zero are reporting a return nobody could have captured.
   */
  slippagePct: number;
  /**
   * Overnight financing on long positions, in percent a year of the position
   * value, as CFD brokers charge it. Zero for a cash share account.
   */
  financingPctPerYear: number;
}

export interface FunnelConfig {
  /** How many of the best technical candidates get a news check (headlines, then Jev). */
  maxToJev: number;
  /** Minimum technical score, out of 100, to be considered at all. */
  minTechnicalScore: number;
  /**
   * When false, Jev's news flags are shown and recorded but do not change any
   * decision. Start here: the paper record then shows whether flagged stocks
   * really do worse before the model is allowed to filter anything.
   */
  jevAffectsRanking: boolean;
  /** Probability at or above which Jev's answer counts as "a headline reports this". */
  jevFlagProbability: number;
  /**
   * Probability from which a red flag, still below jevFlagProbability, means Jev was
   * unsure rather than sure it saw nothing. The dashboard then suggests a Claude
   * check, and the follow-up groups Jev's answers by this band. Never changes a decision.
   */
  jevUnsureFrom: number;
}

export interface NewsConfig {
  /** Only headlines this recent are read; older news is already in the price. */
  lookbackDays: number;
  /** Most recent headlines kept per stock, after dropping round-ups and duplicates. */
  maxHeadlines: number;
  /** Also have Jev read each article in full for the warning signs, not only its title. */
  readFullArticles: boolean;
  /** Characters of an article Jev reads; the news comes first, so the rest is mostly background. */
  maxArticleChars: number;
}

export interface JournalConfig {
  /** Record every "ready" decision as a paper trade, building the forward track record. */
  autoPaperTrade: boolean;
  /** Close a position at the session close after this many sessions without a stop or target. */
  maxHoldingDays: number;
}

/** How one AI, Claude or Codex, is used. Each has its own, set in its panel at the top of the page. */
export interface AiSettings {
  /** Lets the dashboard ask it. It never runs as part of a scan, and it needs its program signed in with the owner's plan. */
  enabled: boolean;
  /** The model's name as its program knows it. */
  model: string;
  effort: AiEffort;
  /** Most web searches for one news check. */
  maxWebSearches: number;
  /**
   * Conviction (1-5) a supportive review needs for the dashboard's "Strong" label.
   * The label also requires every point to be backed by a checked source.
   */
  standoutMinConviction: number;
}

/** How the pages a review cites are checked, whichever AI made it. */
export interface DeepAnalysisConfig {
  /**
   * Jev reads the page each point cites and answers how likely it is that the page
   * states the point. From this probability, with every figure of the point found on
   * the page, the page counts as confirming it.
   */
  pageConfirmAt: number;
  /** Below this probability the page counts as not stating the point; between the two it is unclear. */
  pageRejectBelow: number;
  /** Pieces of a page (each news.maxArticleChars long) Jev reads per point, from the top. */
  pageMaxChunks: number;
  /** Cited pages fetched and read at the same time. */
  pageConcurrency: number;
}

export interface Mt5Config {
  /**
   * Read the account and positions from a running MetaTrader 5 terminal. While on,
   * the broker's positions and equity replace the hand-entered ones for sizing,
   * and only shares the broker offers can be bought. Read-only: nothing is traded.
   */
  enabled: boolean;
  /** Seconds between readings of the terminal for the live view. */
  pollSeconds: number;
  /** "Close to the stop or target" means within this many average daily ranges. */
  nearLevelAtr: number;
  /** Warn about earnings this many days ahead for a held stock. */
  earningsWarningDays: number;
  /** Warn when a position was opened with more than this multiple of the planned risk. */
  oversizeAlertMultiple: number;
}

/** The two ways the app looks for trades; each has its own list, paper record and backtest. */
export type Strategy = "momentum" | "dip";

/**
 * What ends a correction for an entry.
 *   oversold-close  deeply oversold at today's close (Connors' RSI(2) rule): the earliest entry.
 *   reversal-day    oversold within the last few days, then a close above the previous day's high.
 *   reclaim-fast    a close back above the fast average after the correction: the latest of the three.
 */
export type DipTrigger = "oversold-close" | "reversal-day" | "reclaim-fast";

export interface DipWeights {
  trend: number;
  leadership: number;
  depth: number;
  turn: number;
  volatilityFit: number;
}

/** What each part of a company's trend score is worth; the weights sum to 1. */
export interface TrendWeights {
  /** Sales growth, and whether it is speeding up. */
  growth: number;
  /** Cash, debt and profit margins. */
  finances: number;
  /** Price compared with growth. */
  value: number;
  /** Strength against its theme and the market. */
  strength: number;
  /** Buying by insiders and big funds, as found by a review. */
  insiders: number;
  /** New shares being sold, and bad news found by a review. */
  risk: number;
}

/** The Trends tab: themes, company scores and Buy/Wait/Hold/Sell labels for holding months, not weeks. */
export interface TrendsConfig {
  /** Second yardstick next to the market index: the Nasdaq-100, which leans towards growth. */
  growthIndex: string;
  weights: TrendWeights;
  /** Score, out of 100, a Buy needs. */
  buyScore: number;
  /** Below this score a company is not worth waiting for either, and is labelled Pass. */
  passBelow: number;
  /** Yearly sales, in dollars, under which a growth rate says little: one contract can double them. */
  minRevenueTtm: number;
  /** Further than this above its 200-day average, in percent, a stock has run up too far to buy. */
  maxAboveSma200Pct: number;
  /** No Buy with an earnings report this many days away or fewer. */
  minDaysToEarnings: number;
  /** Every company is looked at again this often, and after each earnings report. */
  reviewEveryDays: number;
  /** A review keeps shaping the score and label for this many days. */
  reviewCountsDays: number;
  /** Headlines this recent are given to a review. */
  newsLookbackDays: number;
  stage: {
    /** Companies with prices a theme needs before it gets a stage. */
    minMembers: number;
    /** Typical (median) sales growth, in percent, of a theme that is really growing. */
    minGrowthPct: number;
    /** Share of its stocks above their 200-day average, in percent, for "Growing". */
    growingBreadthPct: number;
    /** "Crowded" needs this share of its stocks above their 200-day average... */
    crowdedBreadthPct: number;
    /** ...and a typical stock this far above it, in percent. */
    crowdedAbovePct: number;
  };
  exit: {
    /** Sales growth has dropped sharply when it is below this, in percent... */
    weakGrowthPct: number;
    /** ...after falling at least this many percentage points, to under half, in one quarter. */
    minDropPts: number;
  };
  /** The Trends tab's own account, also used by its paper record. */
  equity: number;
  riskPerTradePct: number;
  maxPositionPct: number;
  maxPortfolioHeatPct: number;
  maxOpenPositions: number;
  maxPerTheme: number;
  maxAdvParticipationPct: number;
  /** Wider than the short-term tabs' stop: a position held for months has to survive ordinary swings. */
  stopAtrMultiple: number;
  minStopPct: number;
  maxStopPct: number;
  /** Do not chase: the highest price to buy at, in average daily ranges above the close. */
  maxEntryAtr: number;
  /** The daily report's lists, and its search for fast growers in none of the themes. Those are listed, never scored. */
  discovery: {
    /** Sales growth, in percent, both in the last quarter and over the last four. */
    minGrowthPct: number;
    minRevenueTtm: number;
    minMarketCap: number;
    /** Leaves out traders of goods, whose sales swing with prices. */
    minGrossMarginPct: number;
    /** A company this many points short of a Buy, and short of nothing else, is listed as close to one. */
    nearScorePts: number;
    /** Rows shown in each list of the report. */
    show: number;
    /** This many fast growers in one industry are pointed out as a possible new theme. */
    groupFrom: number;
  };
  /** The daily report also shows what this amount would have become. It decides nothing. */
  example: { stake: number; currency: string };
  /** World rules: how far something must move in a year before they say anything. Background only; they change no label. */
  world: {
    /** Oil, gas, copper and gold, in percent. */
    bigMovePct: number;
    bigDollarPct: number;
    /** The US 10-year interest rate, in percentage points. */
    bigRatePoints: number;
    /** An effect that held less often than this, in percent, is not shown: 50 is a coin toss. */
    minHeldPct: number;
    /** Nor is one seen in fewer months than this: they overlap, so a few can all be one event. */
    minMonths: number;
  };
  /** Who a company is connected to, looked up together with a review. */
  connections: {
    /** Customers and competitors change slowly, so they are looked up again only after this many days. */
    refreshEveryDays: number;
    maxWebSearches: number;
  };
}

/** What each part of a Gold mines score is worth; the weights sum to 1. */
export interface GoldWeights {
  /** Cash the business earns in a year against its price. */
  cash: number;
  /** Operating profit against everything the company owns. */
  profit: number;
  /** Smaller companies have more room to grow. */
  size: number;
  /** Price change over a year against the market. */
  strength: number;
}

/**
 * The Gold mines tab: a small, capped side bet on companies that could grow many times
 * over. An equal stake in each and no price stop, because big winners fall a third or
 * more on their way; the stake is the most a pick can lose.
 */
export interface GoldConfig {
  weights: GoldWeights;
  /** Where each part of the score is full; it is zero at 0. */
  fullMarks: { cashYieldPct: number; profitOnAssetsPct: number; excessPct: number };
  minMarketCap: number;
  maxMarketCap: number;
  minRevenueTtm: number;
  minPrice: number;
  /** Average dollars traded per day. */
  minDollarVolume: number;
  /** Sales growth, in percent, both in the last quarter and over the last four. */
  minGrowthPct: number;
  minGrossMarginPct: number;
  /** A year's free cash above this share of the company's value, in percent, is taken for an error in the figures. */
  maxCashYieldPct: number;
  /** New shares over the last fiscal year, in percent of the old ones. */
  maxShareGrowthPct: number;
  /** Debt minus cash, in years of free cash flow. */
  maxDebtYears: number;
  maxAboveSma200Pct: number;
  /** Banks and funds have no sales in the usual sense; the others' sales follow a world price or a regulator, not their own growth. */
  excludedSectors: string[];
  excludedIndustries: string[];
  /** Simulated money for the whole tab; each pick gets an equal part of it. */
  budget: number;
  maxPicks: number;
  /** New picks in any 30 days, so not everything is bought at one moment. */
  maxNewPer30Days: number;
  maxPerIndustry: number;
  maxPerSector: number;
  exit: {
    /** Sales of the last four quarters growing less than this, in percent. */
    minGrowthPct: number;
    maxShareGrowthPct: number;
  };
  /** After this many days without a price a pick is closed at its last one: usually a takeover. */
  noPriceDays: number;
  /** No verdict before this many picks were sold or held for a year. */
  judgeAfterPicks: number;
}

export interface CoinScoreWeights {
  strength: number;
  momentum: number;
  trend: number;
  volume: number;
  breakout: number;
}

/**
 * The Crypto side. The strategies' own numbers are not here: they are the settings the
 * page offers, declared next to each rule in engine/crypto-strategies.ts.
 */
export interface CryptoConfig {
  /** Value of all coins in circulation, in dollars. */
  minMarketCap: number;
  /** Dollars traded in 24 hours on all exchanges together. */
  minDollarVolume: number;
  minHistoryDays: number;
  /** Two sources disagreeing on a coin's price by more than this, in percent, may mean two coins with one ticker. */
  maxPriceGapPct: number;
  /** The scanner's score. */
  weights: CoinScoreWeights;
  /** Altcoins held at once in the paper record and the past-results test; each gets an equal part of the money. */
  maxCoins: number;
  /** Fee and slippage for one side of a trade, in percent. */
  bitcoinCostPct: number;
  altcoinCostPct: number;
  /** Runs the daily scan by itself while the dashboard is open. */
  autoScan: boolean;
  /** Minutes after 00:00 UTC before the day's candles are read. */
  scanDelayMinutes: number;
  /** How often live prices refresh, in seconds. */
  liveSeconds: number;
  /** In the comparison of two coins, today is called unusual when it is among this many percent of the period's highest or lowest days. */
  pairUnusualPct: number;
  backtest: {
    from: string;
    /** Results are also given from this date on, to show whether a rule still works after the first boom. */
    recentFrom: string;
    /** Past volume is known for Binance only; this much there passes about as many coins as minDollarVolume does worldwide. */
    minBinanceVolume: number;
  };
}

/** The search field at the top of the page. It shapes no list and no signal. */
export interface SearchConfig {
  /** Results shown at once, our own lists, the indexes and the rest together. */
  maxResults: number;
  /** Of those, the most that may be market indexes; our own lists take the places they leave. */
  indexPlaces: number;
  /** Of those, how many places are kept for what is on none of our lists. */
  outsidePlaces: number;
  /** Letters needed before anything outside this computer is asked, and the most one search may hold. */
  minLetters: number;
  maxLetters: number;
  /** The pause in typing before the question goes out, in milliseconds. */
  pauseMs: number;
  /** How long an answer from outside is used again. */
  keepMinutes: number;
  /** A coin priced further than this from Binance's coin with the same short name, in percent, is a different coin. */
  maxCoinPriceGapPct: number;
}

/**
 * Claude's own month of paper trading (src/journal/claude-paper.ts). Claude chooses what to buy
 * and sell; these numbers decide how much, and where it gets out. Pretend money only.
 */
export interface ClaudePaperConfig {
  startingCash: number;
  /** How long it runs, in days. */
  days: number;
  maxHoldings: number;
  /** The most of the account in one stock or coin, and in all coins together, in percent. */
  maxHoldingPct: number;
  maxCoinsPct: number;
  /** What one purchase may lose at its stop, in percent of the account; less in a weak market, by regime.defensiveRiskMultiplier. */
  riskPerTradePct: number;
  /** What all holdings together may lose at their stops, in percent of the account. */
  maxOpenRiskPct: number;
  /** The first stop below the price and the one that follows the highest close, in average daily ranges. */
  stopAtr: number;
  trailAtr: number;
  atrDays: number;
  minStopPct: number;
  maxStopPct: number;
  /** The most of a day's usual trading one purchase may be, in percent. */
  maxVolumeSharePct: number;
  /** The smallest part of a share and of a coin that is bought. */
  stockLot: number;
  coinLot: number;
  /** Fee and slippage per side, in percent. */
  bitcoinCostPct: number;
  coinCostPct: number;
}

/** The correction strategy: strong stocks bought in a pullback, before the trend has resumed. */
export interface DipConfig {
  trigger: DipTrigger;
  /** Bars of the recent high the correction is measured from (about three months). */
  highLookback: number;
  /**
   * How far below that high the correction's low must reach, in percent. Shallower
   * is an ordinary pullback, which the momentum list covers; deeper usually means
   * the trend is breaking rather than resting.
   */
  minDepthPct: number;
  maxDepthPct: number;
  /** A leader: its recent high within this percent of its 52-week high. */
  leaderWithinPct: number;
  /** A 2-day RSI at or below this is oversold. */
  oversoldRsi2: number;
  /** How many bars back the oversold day may be for a reversal-day entry. */
  oversoldWithinBars: number;
  /** The correction's low is the lowest low of this many bars; the stop goes just under it. */
  lowLookback: number;
  /** Bars over which strength against the market before the dip is measured. */
  leadershipLookback: number;
  weights: DipWeights;
  /** Minimum dip score, out of 100. 0: the rules decide, the score only ranks. */
  minScore: number;
  /** News window for the dip's news check: long enough to cover the correction itself. */
  newsLookbackDays: number;
  maxHeadlines: number;
  /**
   * Let Jev's news check decide on this list, whatever the momentum list's shadow
   * setting. A fall caused by bad news is the one dip not to buy: results that
   * disappoint tend to keep weighing on a price for weeks.
   */
  jevDecides: boolean;
}

export interface MarketRegimeConfig {
  /** Index used to decide whether the broad market supports long setups. */
  symbol: string;
  /** Regime turns defensive when the index closes below this SMA. */
  smaPeriod: number;
  /** In a defensive regime, per-trade risk is multiplied by this factor. */
  defensiveRiskMultiplier: number;
}

export interface AppConfig {
  hardFilters: HardFilterConfig;
  technical: TechnicalConfig;
  risk: RiskConfig;
  costs: CostConfig;
  funnel: FunnelConfig;
  regime: MarketRegimeConfig;
  journal: JournalConfig;
  news: NewsConfig;
  ai: Record<AiName, AiSettings>;
  deepAnalysis: DeepAnalysisConfig;
  mt5: Mt5Config;
  dip: DipConfig;
  /** The Corrections tab's account and risk rules; `risk` is the Momentum tab's. */
  dipRisk: RiskConfig;
  trends: TrendsConfig;
  gold: GoldConfig;
  crypto: CryptoConfig;
  search: SearchConfig;
  claudePaper: ClaudePaperConfig;
  /** Bars of daily history to request per symbol. */
  historyBars: number;
}

export const DEFAULT_CONFIG: AppConfig = {
  hardFilters: {
    minPrice: 10,
    minAvgVolume: 500_000,
    minAvgDollarVolume: 20_000_000,
    minMarketCap: 300_000_000,
    // The original Finviz screen asked for EPS next year, EPS next 5Y and sales next
    // 5Y growth above 25%. TradingView publishes neither 5-year estimates nor any
    // estimate beyond the current fiscal year, so the closest faithful mapping is
    // current-fiscal-year EPS and sales growth, both against last year's actuals.
    minEpsGrowthFwdPct: 25,
    minSalesGrowthFwdPct: 25,
    minEpsGrowthNext5YPct: null,
    minSalesGrowthNext5YPct: null,
    requireAboveSma: [20, 50, 200],
    minDaysToEarnings: 5,
  },

  technical: {
    // Weights sum to 1; assertWeightsSumToOne() enforces it at startup.
    weights: {
      trend: 0.25,
      relativeStrength: 0.2,
      momentum: 0.15,
      volume: 0.15,
      setup: 0.15,
      volatilityFit: 0.1,
    },
    smaPeriods: { fast: 20, mid: 50, slow: 200 },
    rsiPeriod: 14,
    atrPeriod: 14,
    relativeVolumePeriod: 20,
    momentumLookback: 63,
    shortMomentumLookback: 21,
    benchmark: "AMEX:SPY",
    idealAtrPctRange: [1.5, 5],
    overextendedAtr: 3,
    pivotLeft: 5,
    pivotRight: 5,
  },

  risk: {
    equity: 10_000,
    leverage: 1,
    riskPerTradePct: 1,
    maxPositionPct: 20,
    maxPortfolioHeatPct: 5,
    maxOpenPositions: 5,
    maxPositionsPerIndustry: 1,
    maxPositionsPerSector: 2,
    maxAdvParticipationPct: 1,
    stopAtrMultiple: 2,
    structureBufferAtr: 0.25,
    minStopPct: 0.5,
    maxStopPct: 12,
    targetR: [2, 3.5],
    minRewardToRisk: 2,
  },

  costs: {
    commissionPerShare: 0.005,
    minCommission: 1,
    slippagePct: 0.05,
    financingPctPerYear: 0,
  },

  funnel: {
    maxToJev: 40,
    minTechnicalScore: 55,
    jevAffectsRanking: false,
    jevFlagProbability: 0.7,
    jevUnsureFrom: 0.3,
  },

  regime: {
    symbol: "AMEX:SPY",
    smaPeriod: 200,
    defensiveRiskMultiplier: 0.5,
  },

  journal: {
    autoPaperTrade: true,
    maxHoldingDays: 20,
  },

  news: {
    lookbackDays: 14,
    maxHeadlines: 25,
    readFullArticles: true,
    maxArticleChars: 6000,
  },

  // The same start for both, so their answers can be compared fairly.
  ai: {
    claude: { enabled: true, model: "claude-opus-5-6", effort: "medium", maxWebSearches: 4, standoutMinConviction: 4 },
    codex: { enabled: true, model: "gpt-6.3-astra", effort: "medium", maxWebSearches: 4, standoutMinConviction: 4 },
  },

  deepAnalysis: {
    pageConfirmAt: 0.7,
    pageRejectBelow: 0.3,
    pageMaxChunks: 3,
    pageConcurrency: 4,
  },

  mt5: {
    enabled: false,
    pollSeconds: 5,
    nearLevelAtr: 0.5,
    earningsWarningDays: 7,
    oversizeAlertMultiple: 1.25,
  },

  dip: {
    // Chosen from three textbook entries on a one-year test and an unseen second
    // universe (2026-09-24), where it alone was positive in every slice. Confirmation
    // gave up the first bounce. One year is one regime: the paper record decides.
    trigger: "oversold-close",
    highLookback: 63,
    minDepthPct: 8,
    maxDepthPct: 30,
    leaderWithinPct: 5,
    oversoldRsi2: 10,
    oversoldWithinBars: 3,
    lowLookback: 10,
    leadershipLookback: 126,
    // Weights sum to 1, like the momentum score's.
    weights: {
      trend: 0.2,
      leadership: 0.3,
      depth: 0.15,
      turn: 0.2,
      volatilityFit: 0.15,
    },
    minScore: 0,
    newsLookbackDays: 30,
    maxHeadlines: 40,
    jevDecides: true,
  },

  // The Corrections tab's own account: its size, positions and risk rules are
  // separate from the momentum account's in every way.
  dipRisk: {
    equity: 10_000,
    leverage: 1,
    riskPerTradePct: 1,
    maxPositionPct: 20,
    maxPortfolioHeatPct: 5,
    maxOpenPositions: 5,
    maxPositionsPerIndustry: 1,
    maxPositionsPerSector: 2,
    maxAdvParticipationPct: 1,
    stopAtrMultiple: 2,
    structureBufferAtr: 0.25,
    minStopPct: 0.5,
    maxStopPct: 12,
    targetR: [2, 3.5],
    minRewardToRisk: 2,
  },

  // Starting points, not proven numbers: the paper record on the tab is what tests them.
  trends: {
    growthIndex: "NASDAQ:QQQ",
    weights: { growth: 0.25, finances: 0.2, value: 0.2, strength: 0.15, insiders: 0.1, risk: 0.1 },
    buyScore: 70,
    passBelow: 45,
    minRevenueTtm: 50_000_000,
    maxAboveSma200Pct: 40,
    minDaysToEarnings: 5,
    reviewEveryDays: 7,
    reviewCountsDays: 30,
    newsLookbackDays: 45,
    stage: { minMembers: 5, minGrowthPct: 15, growingBreadthPct: 50, crowdedBreadthPct: 70, crowdedAbovePct: 25 },
    exit: { weakGrowthPct: 10, minDropPts: 10 },
    equity: 10_000,
    riskPerTradePct: 1,
    maxPositionPct: 10,
    maxPortfolioHeatPct: 10,
    maxOpenPositions: 10,
    maxPerTheme: 3,
    maxAdvParticipationPct: 1,
    stopAtrMultiple: 4,
    minStopPct: 5,
    maxStopPct: 25,
    maxEntryAtr: 0.5,
    discovery: { minGrowthPct: 40, minRevenueTtm: 100_000_000, minMarketCap: 1_000_000_000, minGrossMarginPct: 20, nearScorePts: 5, show: 10, groupFrom: 4 },
    example: { stake: 500, currency: "EUR" },
    // Round numbers chosen before the rules were measured with them, not the ones that fit best.
    world: { bigMovePct: 20, bigDollarPct: 5, bigRatePoints: 0.5, minHeldPct: 60, minMonths: 24 },
    connections: { refreshEveryDays: 90, maxWebSearches: 4 },
  },

  // Set by judgement from studies of past big winners (see PROJECT.md), not fitted to prices and not proven.
  gold: {
    weights: { cash: 0.4, profit: 0.3, size: 0.15, strength: 0.15 },
    fullMarks: { cashYieldPct: 10, profitOnAssetsPct: 20, excessPct: 50 },
    minMarketCap: 300_000_000,
    maxMarketCap: 10_000_000_000,
    minRevenueTtm: 50_000_000,
    minPrice: 3,
    minDollarVolume: 3_000_000,
    minGrowthPct: 10,
    minGrossMarginPct: 30,
    maxCashYieldPct: 20,
    maxShareGrowthPct: 5,
    maxDebtYears: 4,
    maxAboveSma200Pct: 50,
    excludedSectors: ["Finance", "Miscellaneous", "Energy Minerals", "Non-Energy Minerals", "Utilities"],
    excludedIndustries: ["Marine Shipping", "Oilfield Services/Equipment", "Contract Drilling", "Oil & Gas Pipelines", "Agricultural Commodities/Milling", "Chemicals: Agricultural"],
    budget: 10_000,
    maxPicks: 20,
    maxNewPer30Days: 5,
    maxPerIndustry: 2,
    maxPerSector: 5,
    exit: { minGrowthPct: 0, maxShareGrowthPct: 15 },
    noPriceDays: 30,
    judgeAfterPicks: 20,
  },
  crypto: {
    minMarketCap: 50_000_000,
    minDollarVolume: 10_000_000,
    minHistoryDays: 365,
    maxPriceGapPct: 5,
    weights: { strength: 0.25, momentum: 0.2, trend: 0.2, volume: 0.2, breakout: 0.15 },
    maxCoins: 10,
    bitcoinCostPct: 0.15,
    altcoinCostPct: 0.3,
    autoScan: true,
    scanDelayMinutes: 10,
    liveSeconds: 15,
    pairUnusualPct: 20,
    backtest: { from: "2020-01-01", recentFrom: "2022-01-01", minBinanceVolume: 1_500_000 },
  },
  search: {
    maxResults: 8,
    indexPlaces: 3,
    outsidePlaces: 2,
    minLetters: 2,
    maxLetters: 40,
    pauseMs: 350,
    keepMinutes: 10,
    maxCoinPriceGapPct: 50,
  },
  claudePaper: {
    startingCash: 10_000,
    days: 31,
    maxHoldings: 8,
    maxHoldingPct: 20,
    maxCoinsPct: 20,
    riskPerTradePct: 1,
    maxOpenRiskPct: 6,
    stopAtr: 2.5,
    trailAtr: 3,
    atrDays: 14,
    minStopPct: 3,
    maxStopPct: 15,
    maxVolumeSharePct: 1,
    stockLot: 0.01,
    coinLot: 0.0001,
    bitcoinCostPct: 0.15,
    coinCostPct: 0.3,
  },

  historyBars: 400,
};

/**
 * A fingerprint of the settings that shape one list's scan, and nothing else: the
 * other tabs' settings, the AIs' and the MT5 link's leave it as it is (a switch
 * of MT5 itself has its own warning). A scan keeps the key it was made with.
 */
export function scanSettingsKey(config: AppConfig, strategy: Strategy): string {
  const { ai: _ai, deepAnalysis: _pages, mt5: _mt5, dipRisk: _dipAccount, trends: _trends, gold: _gold, crypto: _crypto, search: _search, claudePaper: _claudePaper, dip, ...rules } = configFor(config, strategy);
  return fingerprint(JSON.stringify(strategy === "dip" ? { ...rules, dip } : rules));
}

/**
 * The settings a strategy's scan and backtest run with. The dip list asks only for
 * the long-term uptrend (a stock in a correction is below its shorter averages),
 * ranks by its own score, and reads news far enough back to see what started the fall.
 */
export function configFor(config: AppConfig, strategy: Strategy): AppConfig {
  if (strategy === "momentum") return config;
  return {
    ...config,
    risk: config.dipRisk,
    hardFilters: { ...config.hardFilters, requireAboveSma: [config.technical.smaPeriods.slow] },
    funnel: { ...config.funnel, minTechnicalScore: config.dip.minScore, jevAffectsRanking: config.dip.jevDecides },
    news: { ...config.news, lookbackDays: config.dip.newsLookbackDays, maxHeadlines: config.dip.maxHeadlines },
  };
}

/** Fails fast at startup rather than silently producing scores that cannot reach 100. */
export function assertWeightsSumToOne(weights: ScoreWeights | DipWeights | TrendWeights | GoldWeights | CoinScoreWeights): void {
  const total = Object.values(weights).reduce((acc: number, w: number) => acc + w, 0);
  if (Math.abs(total - 1) > 1e-9) {
    throw new Error(
      `score weights must sum to 1, got ${total}: ${JSON.stringify(weights)}`,
    );
  }
  for (const [name, w] of Object.entries(weights)) {
    if (w < 0) throw new Error(`score weight ${name} must not be negative, got ${w}`);
  }
}

/** One account's risk rules; `name` says which account an error is about. */
function validateRisk(risk: RiskConfig, name: string): void {
  if (risk.riskPerTradePct * risk.maxOpenPositions < risk.maxPortfolioHeatPct) {
    // Not an error, but it means the heat cap can never bind and is dead configuration.
    console.warn(
      `[config] ${name}.maxPortfolioHeatPct ${risk.maxPortfolioHeatPct}% is unreachable: ` +
        `${risk.maxOpenPositions} positions at ${risk.riskPerTradePct}% cap out at ` +
        `${risk.riskPerTradePct * risk.maxOpenPositions}%.`,
    );
  }
  if (!Number.isFinite(risk.equity) || risk.equity <= 0) throw new Error(`${name}.equity must be a positive amount`);
  if (!Number.isFinite(risk.leverage) || risk.leverage < 1 || risk.leverage > 4) {
    throw new Error(`${name}.leverage must be between 1 and 4, got ${risk.leverage}`);
  }
  if (risk.minStopPct >= risk.maxStopPct) {
    throw new Error(`${name}.minStopPct must be below ${name}.maxStopPct`);
  }
  const [t1, t2] = risk.targetR;
  if (t1 <= 0 || t2 <= t1) {
    throw new Error(`The stretch target (${t2}x) must be further than the first target (${t1}x)`);
  }
  if (risk.minRewardToRisk > t1) {
    // Nothing could ever qualify: every uncapped plan is worth exactly t1.
    throw new Error(`The minimum reward (${risk.minRewardToRisk}x) cannot exceed the first target (${t1}x)`);
  }
}

export function validateConfig(config: AppConfig): void {
  assertWeightsSumToOne(config.technical.weights);

  const { technical, funnel } = config;
  validateRisk(config.risk, "risk");
  validateRisk(config.dipRisk, "dipRisk");
  const [atrLo, atrHi] = technical.idealAtrPctRange;
  if (atrLo <= 0 || atrHi <= atrLo) {
    throw new Error("technical.idealAtrPctRange must be a positive increasing range");
  }
  const financing = config.costs.financingPctPerYear;
  if (!Number.isFinite(financing) || financing < 0 || financing > 50) {
    throw new Error("costs.financingPctPerYear must be between 0 and 50");
  }
  if (!(funnel.jevFlagProbability > 0 && funnel.jevFlagProbability <= 1)) {
    throw new Error("funnel.jevFlagProbability must be within (0, 1]");
  }
  if (!(Number.isFinite(funnel.jevUnsureFrom) && funnel.jevUnsureFrom > 0 && funnel.jevUnsureFrom < funnel.jevFlagProbability)) {
    throw new Error("funnel.jevUnsureFrom must be above 0 and below funnel.jevFlagProbability");
  }
  const { news, deepAnalysis } = config;
  if (!Number.isInteger(news.lookbackDays) || news.lookbackDays < 1) throw new Error("news.lookbackDays must be a positive integer");
  if (!Number.isInteger(news.maxHeadlines) || news.maxHeadlines < 1) throw new Error("news.maxHeadlines must be a positive integer");
  if (!Number.isInteger(news.maxArticleChars) || news.maxArticleChars < 500 || news.maxArticleChars > 20_000) {
    throw new Error("news.maxArticleChars must be a whole number from 500 to 20000");
  }
  for (const name of AI_NAMES) {
    const { model, effort, maxWebSearches, standoutMinConviction } = config.ai[name];
    if (!/^[a-z0-9][a-z0-9.-]*$/.test(model)) throw new Error(`ai.${name}.model must be a model's name`);
    if (!AI_EFFORTS.includes(effort)) throw new Error(`ai.${name}.effort must be one of ${AI_EFFORTS.join(", ")}`);
    // A review without search could only repeat the model's memory, which is exactly
    // where stale or invented news would come from.
    if (!Number.isInteger(maxWebSearches) || maxWebSearches < 1 || maxWebSearches > 10) throw new Error(`ai.${name}.maxWebSearches must be a whole number from 1 to 10`);
    if (!Number.isInteger(standoutMinConviction) || standoutMinConviction < 1 || standoutMinConviction > 5) {
      throw new Error(`ai.${name}.standoutMinConviction must be a whole number from 1 to 5`);
    }
  }
  const { mt5 } = config;
  if (!Number.isInteger(mt5.pollSeconds) || mt5.pollSeconds < 2 || mt5.pollSeconds > 60) {
    throw new Error("mt5.pollSeconds must be a whole number from 2 to 60");
  }
  if (!(mt5.nearLevelAtr >= 0) || mt5.nearLevelAtr > 5) throw new Error("mt5.nearLevelAtr must be between 0 and 5");
  if (!Number.isInteger(mt5.earningsWarningDays) || mt5.earningsWarningDays < 0) {
    throw new Error("mt5.earningsWarningDays must be a whole number of days");
  }
  if (!(mt5.oversizeAlertMultiple >= 1)) throw new Error("mt5.oversizeAlertMultiple must be at least 1");
  if (!(deepAnalysis.pageRejectBelow > 0 && deepAnalysis.pageRejectBelow < deepAnalysis.pageConfirmAt && deepAnalysis.pageConfirmAt <= 1)) {
    throw new Error("deepAnalysis.pageRejectBelow must be above 0 and below deepAnalysis.pageConfirmAt, which must be at most 1");
  }
  if (!Number.isInteger(deepAnalysis.pageMaxChunks) || deepAnalysis.pageMaxChunks < 1 || deepAnalysis.pageMaxChunks > 10) {
    throw new Error("deepAnalysis.pageMaxChunks must be a whole number from 1 to 10");
  }
  if (!Number.isInteger(deepAnalysis.pageConcurrency) || deepAnalysis.pageConcurrency < 1 || deepAnalysis.pageConcurrency > 10) {
    throw new Error("deepAnalysis.pageConcurrency must be a whole number from 1 to 10");
  }
  if (!Number.isInteger(config.journal.maxHoldingDays) || config.journal.maxHoldingDays < 1) {
    throw new Error("journal.maxHoldingDays must be a positive integer");
  }
  validateDip(config.dip);
  validateTrends(config.trends);
  validateGold(config.gold, config.costs);
  validateCrypto(config.crypto);
  validateSearch(config.search);
  validateClaudePaper(config.claudePaper);
}

function validateCrypto(c: CryptoConfig): void {
  assertWeightsSumToOne(c.weights);
  const within = (name: string, value: number, lo: number, hi: number): void => {
    if (!Number.isFinite(value) || value < lo || value > hi) throw new Error(`crypto.${name} must be from ${lo} to ${hi}, got ${value}`);
  };
  const whole = (name: string, value: number, lo: number, hi: number): void => {
    within(name, value, lo, hi);
    if (!Number.isInteger(value)) throw new Error(`crypto.${name} must be a whole number, got ${value}`);
  };
  within("minMarketCap", c.minMarketCap, 0, 1e13);
  within("minDollarVolume", c.minDollarVolume, 0, 1e12);
  // The longest average needs 200 days before it means anything.
  whole("minHistoryDays", c.minHistoryDays, 200, 900);
  within("maxPriceGapPct", c.maxPriceGapPct, 0.5, 50);
  whole("maxCoins", c.maxCoins, 1, 50);
  within("bitcoinCostPct", c.bitcoinCostPct, 0, 5);
  within("altcoinCostPct", c.altcoinCostPct, 0, 5);
  if (typeof c.autoScan !== "boolean") throw new Error("crypto.autoScan must be on or off");
  whole("scanDelayMinutes", c.scanDelayMinutes, 1, 720);
  whole("liveSeconds", c.liveSeconds, 5, 300);
  // From half of the days on, a day could be both among the highest and among the lowest.
  within("pairUnusualPct", c.pairUnusualPct, 1, 49);
  within("backtest.minBinanceVolume", c.backtest.minBinanceVolume, 0, 1e12);
  const { from, recentFrom } = c.backtest;
  for (const [name, value] of Object.entries({ from, recentFrom })) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || Number.isNaN(Date.parse(value))) throw new Error(`crypto.backtest.${name} must be a date such as 2020-01-01, got ${value}`);
  }
  if (from >= recentFrom) throw new Error("crypto.backtest.from must be before crypto.backtest.recentFrom");
}

function validateSearch(s: SearchConfig): void {
  const whole = (name: keyof SearchConfig, lo: number, hi: number): void => {
    if (!Number.isInteger(s[name]) || s[name] < lo || s[name] > hi) throw new Error(`search.${name} must be a whole number from ${lo} to ${hi}, got ${s[name]}`);
  };
  whole("maxResults", 3, 20);
  // At least one place each, or one kind could never be seen.
  whole("outsidePlaces", 1, s.maxResults - 2);
  whole("indexPlaces", 1, s.maxResults - s.outsidePlaces - 1);
  // One letter fits thousands of companies, and would be asked for with every word typed.
  whole("minLetters", 2, 10);
  whole("maxLetters", s.minLetters, 100);
  whole("pauseMs", 100, 5000);
  whole("keepMinutes", 1, 1440);
  if (!Number.isFinite(s.maxCoinPriceGapPct) || s.maxCoinPriceGapPct < 5 || s.maxCoinPriceGapPct > 95) throw new Error(`search.maxCoinPriceGapPct must be from 5 to 95, got ${s.maxCoinPriceGapPct}`);
}

function validateClaudePaper(c: ClaudePaperConfig): void {
  const within = (name: keyof ClaudePaperConfig, lo: number, hi: number): void => {
    if (!Number.isFinite(c[name]) || c[name] < lo || c[name] > hi) throw new Error(`claudePaper.${name} must be from ${lo} to ${hi}, got ${c[name]}`);
  };
  within("startingCash", 100, 1e9);
  within("days", 1, 366);
  within("maxHoldings", 1, 50);
  within("maxHoldingPct", 1, 100);
  within("maxCoinsPct", 0, 100);
  within("riskPerTradePct", 0.1, 3);
  within("maxOpenRiskPct", c.riskPerTradePct, 25);
  within("stopAtr", 0.5, 10);
  // A stop that follows more closely than the first one would be raised on the first day.
  within("trailAtr", c.stopAtr, 15);
  within("minStopPct", 0.1, 20);
  within("maxStopPct", c.minStopPct + 0.1, 50);
  within("maxVolumeSharePct", 0.01, 5);
  within("stockLot", 0.0001, 1);
  within("coinLot", 1e-8, 1);
  within("bitcoinCostPct", 0, 5);
  within("coinCostPct", 0, 5);
  for (const name of ["days", "maxHoldings", "atrDays"] as const) if (!Number.isInteger(c[name]) || c[name] < 1) throw new Error(`claudePaper.${name} must be a whole number above zero, got ${c[name]}`);
}

function validateGold(g: GoldConfig, costs: CostConfig): void {
  assertWeightsSumToOne(g.weights);
  const within = (name: string, value: number, lo: number, hi: number): void => {
    if (!Number.isFinite(value) || value < lo || value > hi) throw new Error(`gold.${name} must be from ${lo} to ${hi}, got ${value}`);
  };
  const whole = (name: string, value: number, lo: number, hi: number): void => {
    within(name, value, lo, hi);
    if (!Number.isInteger(value)) throw new Error(`gold.${name} must be a whole number, got ${value}`);
  };
  within("fullMarks.cashYieldPct", g.fullMarks.cashYieldPct, 1, 100);
  within("fullMarks.profitOnAssetsPct", g.fullMarks.profitOnAssetsPct, 1, 100);
  within("fullMarks.excessPct", g.fullMarks.excessPct, 1, 1000);
  within("maxMarketCap", g.maxMarketCap, 1e8, 1e13);
  if (!(g.minMarketCap > 0 && g.minMarketCap < g.maxMarketCap)) throw new Error("gold.minMarketCap must be above 0 and below gold.maxMarketCap");
  within("minRevenueTtm", g.minRevenueTtm, 0, 1e12);
  within("minPrice", g.minPrice, 0, 1000);
  within("minDollarVolume", g.minDollarVolume, 0, 1e12);
  within("minGrowthPct", g.minGrowthPct, 0, 1000);
  within("minGrossMarginPct", g.minGrossMarginPct, 0, 100);
  within("maxCashYieldPct", g.maxCashYieldPct, g.fullMarks.cashYieldPct, 100);
  within("maxShareGrowthPct", g.maxShareGrowthPct, 0, 100);
  within("maxDebtYears", g.maxDebtYears, 0, 50);
  within("maxAboveSma200Pct", g.maxAboveSma200Pct, 1, 500);
  within("budget", g.budget, 100, 1e9);
  whole("maxPicks", g.maxPicks, 5, 100);
  whole("maxNewPer30Days", g.maxNewPer30Days, 1, 100);
  whole("maxPerIndustry", g.maxPerIndustry, 1, 100);
  whole("maxPerSector", g.maxPerSector, g.maxPerIndustry, 100);
  within("exit.maxShareGrowthPct", g.exit.maxShareGrowthPct, g.maxShareGrowthPct, 1000);
  // A company that may be bought must not be one to sell.
  within("exit.minGrowthPct", g.exit.minGrowthPct, -100, g.minGrowthPct);
  whole("noPriceDays", g.noPriceDays, 10, 365);
  whole("judgeAfterPicks", g.judgeAfterPicks, 5, 1000);
  const stake = g.budget / g.maxPicks;
  if (stake < 10 * costs.minCommission) {
    throw new Error(`Gold mines: $${stake.toFixed(2)} per company is too little when every order costs $${costs.minCommission.toFixed(2)}; use more money or fewer companies`);
  }
}

function validateTrends(t: TrendsConfig): void {
  assertWeightsSumToOne(t.weights);
  const within = (name: string, value: number, lo: number, hi: number): void => {
    if (!Number.isFinite(value) || value < lo || value > hi) throw new Error(`trends.${name} must be from ${lo} to ${hi}, got ${value}`);
  };
  const whole = (name: string, value: number, lo: number, hi: number): void => {
    within(name, value, lo, hi);
    if (!Number.isInteger(value)) throw new Error(`trends.${name} must be a whole number, got ${value}`);
  };
  within("buyScore", t.buyScore, 1, 100);
  if (!(t.passBelow >= 0 && t.passBelow < t.buyScore)) throw new Error("trends.passBelow must be at least 0 and below trends.buyScore");
  within("minRevenueTtm", t.minRevenueTtm, 0, 1e12);
  within("maxAboveSma200Pct", t.maxAboveSma200Pct, 1, 500);
  whole("minDaysToEarnings", t.minDaysToEarnings, 0, 60);
  whole("reviewEveryDays", t.reviewEveryDays, 1, 90);
  whole("reviewCountsDays", t.reviewCountsDays, 1, 180);
  whole("newsLookbackDays", t.newsLookbackDays, 3, 180);
  whole("stage.minMembers", t.stage.minMembers, 1, 50);
  within("stage.minGrowthPct", t.stage.minGrowthPct, 0, 500);
  within("stage.growingBreadthPct", t.stage.growingBreadthPct, 0, 100);
  within("stage.crowdedBreadthPct", t.stage.crowdedBreadthPct, t.stage.growingBreadthPct, 100);
  within("stage.crowdedAbovePct", t.stage.crowdedAbovePct, 0, 500);
  within("exit.weakGrowthPct", t.exit.weakGrowthPct, 0, 100);
  within("exit.minDropPts", t.exit.minDropPts, 0, 1000);
  within("equity", t.equity, 100, 1e9);
  within("riskPerTradePct", t.riskPerTradePct, 0.1, 3);
  within("maxPositionPct", t.maxPositionPct, 1, 100);
  within("maxPortfolioHeatPct", t.maxPortfolioHeatPct, 0.5, 30);
  whole("maxOpenPositions", t.maxOpenPositions, 1, 50);
  whole("maxPerTheme", t.maxPerTheme, 1, 50);
  within("maxAdvParticipationPct", t.maxAdvParticipationPct, 0.01, 10);
  within("stopAtrMultiple", t.stopAtrMultiple, 1, 10);
  within("maxStopPct", t.maxStopPct, 5, 50);
  if (!(t.minStopPct > 0 && t.minStopPct < t.maxStopPct)) throw new Error("trends.minStopPct must be above 0 and below trends.maxStopPct");
  within("maxEntryAtr", t.maxEntryAtr, 0, 5);
  within("discovery.minGrowthPct", t.discovery.minGrowthPct, 1, 1000);
  within("discovery.minRevenueTtm", t.discovery.minRevenueTtm, 0, 1e12);
  within("discovery.minMarketCap", t.discovery.minMarketCap, 0, 1e13);
  within("discovery.minGrossMarginPct", t.discovery.minGrossMarginPct, -100, 100);
  within("discovery.nearScorePts", t.discovery.nearScorePts, 0, 50);
  whole("discovery.show", t.discovery.show, 1, 50);
  whole("discovery.groupFrom", t.discovery.groupFrom, 2, 50);
  within("example.stake", t.example.stake, 1, 1e9);
  if (!/^[A-Z]{3}$/.test(t.example.currency)) throw new Error(`trends.example.currency must be a three-letter code such as EUR, got ${t.example.currency}`);
  within("world.bigMovePct", t.world.bigMovePct, 1, 100);
  within("world.bigDollarPct", t.world.bigDollarPct, 0.5, 50);
  within("world.bigRatePoints", t.world.bigRatePoints, 0.05, 10);
  // At 50 or below a rule says no more than a coin toss would.
  within("world.minHeldPct", t.world.minHeldPct, 51, 100);
  whole("world.minMonths", t.world.minMonths, 12, 240);
  whole("connections.refreshEveryDays", t.connections.refreshEveryDays, 1, 365);
  // Without search these could only repeat the model's memory.
  whole("connections.maxWebSearches", t.connections.maxWebSearches, 1, 10);
}

const DIP_TRIGGERS: readonly DipTrigger[] = ["oversold-close", "reversal-day", "reclaim-fast"];

function validateDip(dip: DipConfig): void {
  assertWeightsSumToOne(dip.weights);
  if (!DIP_TRIGGERS.includes(dip.trigger)) throw new Error(`dip.trigger must be one of ${DIP_TRIGGERS.join(", ")}, got ${String(dip.trigger)}`);
  const wholeFrom = (name: string, value: number, lo: number, hi: number): void => {
    if (!Number.isInteger(value) || value < lo || value > hi) throw new Error(`dip.${name} must be a whole number from ${lo} to ${hi}, got ${value}`);
  };
  wholeFrom("highLookback", dip.highLookback, 20, 252);
  wholeFrom("oversoldWithinBars", dip.oversoldWithinBars, 1, 10);
  wholeFrom("lowLookback", dip.lowLookback, 3, 60);
  wholeFrom("leadershipLookback", dip.leadershipLookback, 20, 252);
  wholeFrom("newsLookbackDays", dip.newsLookbackDays, 3, 90);
  wholeFrom("maxHeadlines", dip.maxHeadlines, 1, 100);
  if (!(dip.minDepthPct > 0 && dip.minDepthPct < dip.maxDepthPct && dip.maxDepthPct < 100)) {
    throw new Error(`dip depth must satisfy 0 < minDepthPct < maxDepthPct < 100, got ${dip.minDepthPct} and ${dip.maxDepthPct}`);
  }
  if (!(dip.leaderWithinPct >= 0 && dip.leaderWithinPct < 50)) throw new Error("dip.leaderWithinPct must be from 0 to 50");
  if (!(dip.oversoldRsi2 > 0 && dip.oversoldRsi2 < 50)) throw new Error("dip.oversoldRsi2 must be between 0 and 50");
  if (!(dip.minScore >= 0 && dip.minScore <= 100)) throw new Error("dip.minScore must be from 0 to 100");
  if (typeof dip.jevDecides !== "boolean") throw new Error("dip.jevDecides must be on or off");
}
