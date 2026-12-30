/**
 * The settings the dashboard may change, and how submitted values become
 * config.json overrides.
 *
 * Only fields listed here can be written, each with a type and a range, and the
 * merged result must still pass validateConfig. config.json keeps only the
 * values that differ from the defaults, so a later change to a default still
 * reaches anyone who never touched that setting.
 */

import type { AppConfig } from "../config.ts";
import { AI_EFFORTS, AI_NAMES, AI_TITLES, type AiEffort, type AiName } from "../data/ai.ts";

export interface SettingField {
  /** Dotted path into AppConfig; a numeric segment indexes an array. */
  path: string;
  /** "Claude" and "Codex" are shown under their buttons at the top of the page, everything else in Settings. */
  section: "Account" | "Trade plan" | "Screen" | "Corrections" | "Corrections account" | "Trends" | "Gold mines" | "Crypto" | "Claude" | "Codex" | "AI" | "MetaTrader 5" | "Costs";
  /** Something the owner should look at; everything else is folded away under "Advanced". */
  basic?: true;
  label: string;
  help: string;
  kind: "number" | "integer" | "boolean" | "choice";
  unit?: string;
  min?: number;
  max?: number;
  step?: number;
  choices?: readonly string[];
  /** What the page calls each choice, when its own name says little. */
  choiceNames?: Readonly<Record<string, string>>;
}

const EFFORT_NAMES: Readonly<Record<AiEffort, string>> = { low: "Quick", medium: "Normal", high: "Thorough" };

/** The models offered for each AI, the standard one first. */
const MODELS: Readonly<Record<AiName, Readonly<Record<string, string>>>> = {
  claude: { "claude-opus-5-6": "Opus 5.6 (standard)", "claude-sonnet-5-6": "Sonnet 5.6 (faster and lighter)" },
  codex: { "gpt-6.3-astra": "GPT-6.3 Astra (standard)", "gpt-6.2-sol": "GPT-6.2 Sol (faster and lighter)" },
};
const PLANS: Readonly<Record<AiName, string>> = { claude: "Claude", codex: "ChatGPT" };

/** One AI's panel: the same fields for each. */
const aiFields = (name: AiName): SettingField[] => {
  const title = AI_TITLES[name];
  const section = title as "Claude" | "Codex";
  return [
    { path: `ai.${name}.enabled`, section, basic: true, label: `Use ${title}`, kind: "boolean", help: `Off: ${title} is left out of the news checks. You stay signed in.` },
    {
      path: `ai.${name}.effort`, section, basic: true, label: "How carefully it checks", kind: "choice", choices: AI_EFFORTS, choiceNames: EFFORT_NAMES,
      help: `Slower checks look deeper and use more of your ${PLANS[name]} plan. You can leave it on Normal.`,
    },
    { path: `ai.${name}.model`, section, label: "Model", kind: "choice", choices: Object.keys(MODELS[name]), choiceNames: MODELS[name], help: `Which of the company's models answers.` },
    { path: `ai.${name}.maxWebSearches`, section, label: "Web searches", unit: "at most", kind: "integer", min: 1, max: 10, step: 1, help: "Per news check. At least one, so every news point can be checked against a real page." },
    { path: `ai.${name}.standoutMinConviction`, section, label: "“Strong” label from", unit: "/ 5", kind: "integer", min: 3, max: 5, step: 1, help: `How sure ${title} must be before a stock gets the ★ Strong label. Every point it makes must also be backed by a page it really found.` },
  ];
};

/** One account's size and risk rules, and its trade plan: the Momentum tab's live under `risk`. */
const ACCOUNT_FIELDS: readonly SettingField[] = [
  {
    path: "risk.equity", section: "Account", basic: true, label: "Account size", unit: "$", kind: "number", min: 100, max: 1e9, step: 100,
    help: "Your account value before the trades you record here. Their profit and loss is added on top. Change it after a deposit or withdrawal. Not used while MetaTrader 5 is on: your MT5 account's equity is used instead.",
  },
  {
    path: "risk.leverage", section: "Account", label: "Leverage", unit: "×", kind: "number", min: 1, max: 4, step: 0.5,
    help: "1 = cash account, 2 = typical US margin account. Buying power is account × leverage, so positions can be larger in dollars. The loss at a stop stays at your risk per trade, but a gap through a stop costs more, and your broker charges interest on borrowed money. It is your own limit: while MetaTrader 5 is on, a share also never gets more leverage than your broker allows on it, nor more margin than the account has free.",
  },
  {
    path: "risk.riskPerTradePct", section: "Account", basic: true, label: "Risk per trade", unit: "% of account", kind: "number", min: 0.1, max: 3, step: 0.05,
    help: "What you lose if a trade hits its stop. 1% is a common ceiling.",
  },
  {
    path: "risk.maxPortfolioHeatPct", section: "Account", label: "Total risk limit", unit: "% of account", kind: "number", min: 0.5, max: 15, step: 0.5,
    help: "The most you would lose if every open stop were hit at once.",
  },
  { path: "risk.maxOpenPositions", section: "Account", label: "Maximum positions", kind: "integer", min: 1, max: 20, step: 1, help: "How many stocks you hold at once." },
  {
    path: "risk.maxPositionPct", section: "Account", label: "Largest position", unit: "% of buying power", kind: "number", min: 5, max: 100, step: 1,
    help: "Caps how much of your buying power one stock can take.",
  },
  { path: "risk.maxPositionsPerIndustry", section: "Account", label: "Per industry", kind: "integer", min: 1, max: 10, step: 1, help: "Stocks in the same industry tend to move together." },
  { path: "risk.maxPositionsPerSector", section: "Account", label: "Per sector", kind: "integer", min: 1, max: 10, step: 1, help: "The same idea, one level broader." },

  {
    path: "risk.stopAtrMultiple", section: "Trade plan", label: "Stop distance", unit: "× daily range", kind: "number", min: 1, max: 5, step: 0.25,
    help: "How far below the entry the stop sits when no swing low is closer, in average daily ranges (ATR).",
  },
  { path: "risk.targetR.0", section: "Trade plan", label: "First target", unit: "× risk", kind: "number", min: 1, max: 10, step: 0.5, help: "The main profit target, in multiples of the risk taken." },
  { path: "risk.targetR.1", section: "Trade plan", label: "Stretch target", unit: "× risk", kind: "number", min: 1.5, max: 15, step: 0.5, help: "A second, further target." },
  {
    path: "risk.minRewardToRisk", section: "Trade plan", label: "Minimum reward", unit: "× risk", kind: "number", min: 1, max: 10, step: 0.5,
    help: "Skip ideas whose first target, after resistance, is worth less than this.",
  },
];

/** Where the Corrections account's fields differ from the Momentum account's. */
const DIP_ACCOUNT_CHANGES: Readonly<Record<string, Partial<SettingField>>> = {
  "risk.equity": {
    help: "The Corrections tab's own account, separate from the Momentum account: its size, its positions and its risk. Profit and loss of the trades recorded on this tab are added on top.",
  },
  "risk.leverage": {
    help: "1 = cash account, 2 = typical US margin account. Buying power is this account × leverage. MetaTrader 5, when on, is the Momentum tab's account; this one always uses the size above.",
  },
  "risk.riskPerTradePct": { max: 10, help: "What you lose if a trade hits its stop, as a share of this account." },
  "risk.maxPortfolioHeatPct": { max: 100, help: "The most this account would lose if every open stop were hit at once." },
};

/** The same fields for the Corrections tab's separate account, under `dipRisk`. */
const DIP_ACCOUNT_FIELDS: readonly SettingField[] = ACCOUNT_FIELDS.map((f) => ({
  ...f,
  path: f.path.replace(/^risk\./, "dipRisk."),
  section: "Corrections account",
  ...DIP_ACCOUNT_CHANGES[f.path],
}));

export const SETTING_FIELDS: readonly SettingField[] = [
  ...ACCOUNT_FIELDS,
  ...DIP_ACCOUNT_FIELDS,

  { path: "hardFilters.minPrice", section: "Screen", label: "Minimum price", unit: "$", kind: "number", min: 1, max: 1000, step: 1, help: "Avoids penny stocks." },
  { path: "hardFilters.minAvgVolume", section: "Screen", label: "Minimum daily volume", unit: "shares", kind: "integer", min: 10_000, max: 100_000_000, step: 50_000, help: "Average shares traded per day over about three months." },
  { path: "hardFilters.minMarketCap", section: "Screen", label: "Minimum company size", unit: "$", kind: "number", min: 50_000_000, max: 1e12, step: 50_000_000, help: "Market capitalisation." },
  { path: "hardFilters.minEpsGrowthFwdPct", section: "Screen", label: "Earnings growth this year", unit: "%", kind: "number", min: -100, max: 1000, step: 5, help: "Analysts' estimate for this fiscal year against last year's reported figure." },
  { path: "hardFilters.minSalesGrowthFwdPct", section: "Screen", label: "Sales growth this year", unit: "%", kind: "number", min: -100, max: 1000, step: 5, help: "The same comparison for revenue." },
  { path: "hardFilters.minDaysToEarnings", section: "Screen", label: "Days clear of earnings", kind: "integer", min: 0, max: 60, step: 1, help: "Skip stocks reporting sooner than this." },
  { path: "funnel.minTechnicalScore", section: "Screen", label: "Minimum chart score", unit: "/ 100", kind: "integer", min: 0, max: 100, step: 1, help: "Stocks scoring lower are not considered." },

  {
    path: "funnel.jevAffectsRanking", section: "AI", label: "Let Jev affect decisions", kind: "boolean",
    help: "On: a stock can be Buy only after Jev has read its recent news and found no agreed takeover, share sale, earnings miss or forecast cut, or regulator problem; otherwise it waits on Watch. Off (shadow mode): Jev's answers are shown and recorded but change nothing. Either way Jev never changes the score, the stop or the number of shares. The paper record shows whether flagged stocks really do worse.",
  },
  { path: "funnel.maxToJev", section: "AI", label: "Stocks news-checked", kind: "integer", min: 0, max: 200, step: 5, help: "The best-scoring candidates, per scan, whose headlines Jev reads. Costs a small fraction of a cent each." },
  { path: "funnel.jevFlagProbability", section: "AI", label: "Jev flag threshold", kind: "number", min: 0.5, max: 1, step: 0.05, help: "How sure Jev must be that the news reports an event before its answer counts as Yes. 0.7 means 70%." },
  { path: "funnel.jevUnsureFrom", section: "AI", label: "Jev unsure from", kind: "number", min: 0.1, max: 0.6, step: 0.05, help: "Below the flag threshold but at or above this, Jev is unsure about a warning sign: the dashboard suggests a news check by an AI. It never changes a decision. Must stay below the flag threshold." },
  { path: "news.readFullArticles", section: "AI", label: "Jev reads full articles", kind: "boolean", help: "Besides the titles, Jev reads each recent article in full for takeovers, share sales, misses, regulator problems, downgrades and setbacks at the company. Costs well under a cent a day; each article is read once." },
  { path: "news.lookbackDays", section: "AI", label: "News window", unit: "days", kind: "integer", min: 3, max: 60, step: 1, help: "Only headlines this recent are read by Jev and given to Claude and Codex. A review from an earlier scan keeps counting for this long; after that it is kept for reference only." },

  ...AI_NAMES.flatMap(aiFields),

  {
    path: "dip.trigger", section: "Corrections", label: "Entry", kind: "choice", choices: ["oversold-close", "reversal-day", "reclaim-fast"],
    help: "When the Corrections tab buys. oversold-close: the day it closes deeply oversold (the earliest; best in the one-year test). reversal-day: after an oversold day, once it closes above the previous day's high. reclaim-fast: once it closes back above its 20-day average (the latest).",
  },
  { path: "dip.minDepthPct", section: "Corrections", label: "Smallest correction", unit: "% below the high", kind: "number", min: 3, max: 20, step: 1, help: "Less than this is an ordinary pullback, which the Momentum tab covers." },
  { path: "dip.maxDepthPct", section: "Corrections", label: "Deepest correction", unit: "% below the high", kind: "number", min: 15, max: 50, step: 1, help: "Deeper than this usually means the trend is breaking rather than resting." },
  { path: "dip.oversoldRsi2", section: "Corrections", label: "Oversold level", unit: "2-day RSI", kind: "number", min: 2, max: 30, step: 1, help: "A 2-day RSI at or below this counts as sold hard. Lower is rarer and deeper." },
  { path: "dip.newsLookbackDays", section: "Corrections", label: "News window", unit: "days", kind: "integer", min: 7, max: 60, step: 1, help: "How far back Jev reads a correction's news: long enough to see what started the fall." },
  {
    path: "dip.jevDecides", section: "Corrections", label: "Let Jev decide here", kind: "boolean",
    help: "On: a correction is bought only after Jev has read its news and found no agreed takeover, share sale, earnings miss or forecast cut, or regulator problem. A fall caused by bad news is the dip not to buy. Off: shown only (shadow mode). Separate from the Momentum tab's switch.",
  },

  { path: "trends.equity", section: "Trends", basic: true, label: "Account size", unit: "$", kind: "number", min: 100, max: 1e9, step: 100, help: "The Trends tab's own account, separate from the other two. Share counts and the paper record use it." },
  { path: "trends.riskPerTradePct", section: "Trends", basic: true, label: "Risk per position", unit: "% of account", kind: "number", min: 0.1, max: 3, step: 0.05, help: "What you lose if a position hits its stop." },
  { path: "trends.maxPositionPct", section: "Trends", label: "Largest position", unit: "% of account", kind: "number", min: 1, max: 100, step: 1, help: "Caps how much of the account one company can take." },
  { path: "trends.maxOpenPositions", section: "Trends", label: "Maximum positions", kind: "integer", min: 1, max: 50, step: 1, help: "How many companies the paper record holds at once, and the limit for your own." },
  { path: "trends.maxPerTheme", section: "Trends", label: "Per theme", kind: "integer", min: 1, max: 50, step: 1, help: "Companies in one theme rise and fall together, so several are close to one bet." },
  { path: "trends.stopAtrMultiple", section: "Trends", label: "Stop distance", unit: "× daily range", kind: "number", min: 1, max: 10, step: 0.5, help: "Wider than on the other tabs, because a position held for months has to survive ordinary swings." },
  { path: "trends.buyScore", section: "Trends", label: "Score needed to buy", unit: "/ 100", kind: "integer", min: 1, max: 100, step: 1, help: "A starting point, not a proven number. A higher score does not mean a higher chance of profit until the paper record shows it." },
  { path: "trends.maxAboveSma200Pct", section: "Trends", label: "Too far above average", unit: "% above 200-day", kind: "number", min: 1, max: 500, step: 5, help: "A stock further above its 200-day average than this has run up too far to buy." },
  { path: "trends.minDaysToEarnings", section: "Trends", label: "Days clear of earnings", kind: "integer", min: 0, max: 60, step: 1, help: "No Buy with an earnings report this close." },
  { path: "trends.reviewEveryDays", section: "Trends", label: "Check again every", unit: "days", kind: "integer", min: 1, max: 90, step: 1, help: "How often each company comes up for review, besides after every earnings report." },

  { path: "gold.budget", section: "Gold mines", label: "Money for this tab", unit: "$", kind: "number", min: 100, max: 1e9, step: 100, help: "Simulated. Each new pick gets an equal part of it: this amount divided by the most companies." },
  { path: "gold.maxPicks", section: "Gold mines", label: "Most companies", kind: "integer", min: 5, max: 100, step: 1, help: "A few companies make nearly all the gains, so holding too few makes it likely to miss them." },
  { path: "gold.maxNewPer30Days", section: "Gold mines", label: "New ones in 30 days", kind: "integer", min: 1, max: 100, step: 1, help: "Spreads the purchases over time instead of buying everything at one moment." },
  { path: "gold.maxPerIndustry", section: "Gold mines", label: "Per industry", kind: "integer", min: 1, max: 100, step: 1, help: "Companies in one industry rise and fall together." },
  { path: "gold.maxPerSector", section: "Gold mines", label: "Per sector", kind: "integer", min: 1, max: 100, step: 1, help: "The same for the wider group, such as all software and internet companies. Not below the limit per industry." },
  { path: "gold.minGrowthPct", section: "Gold mines", label: "Smallest sales growth", unit: "% a year", kind: "number", min: 0, max: 1000, step: 1, help: "Needed in the last quarter and over the last four. Studies found that very fast past growth does not predict big winners, so it only has to be there." },

  { path: "crypto.minMarketCap", section: "Crypto", label: "Smallest coin value", unit: "$", kind: "number", min: 0, max: 1e13, step: 1e6, help: "All coins in circulation together. Smaller coins are easier to push up and down." },
  { path: "crypto.minDollarVolume", section: "Crypto", label: "Least traded per day", unit: "$", kind: "number", min: 0, max: 1e12, step: 1e6, help: "On all exchanges in the last 24 hours. With little trading you may not get the price you see." },
  { path: "crypto.maxCoins", section: "Crypto", label: "Coins at once", kind: "integer", min: 1, max: 50, step: 1, help: "In the paper record and the past results; each coin gets an equal part of the money. After a change, work out the past results again." },
  { path: "crypto.autoScan", section: "Crypto", label: "Scan by itself every day", kind: "boolean", help: "Shortly after 00:00 UTC while the dashboard is running, or when you next start it." },
  { path: "crypto.liveSeconds", section: "Crypto", label: "Refresh live prices every", unit: "seconds", kind: "integer", min: 5, max: 300, step: 5, help: "Only while the Crypto page is open." },

  { path: "costs.commissionPerShare", section: "Costs", label: "Commission per share", unit: "$", kind: "number", min: 0, max: 1, step: 0.001, help: "Used by the paper record and the backtest." },
  { path: "costs.minCommission", section: "Costs", label: "Minimum commission", unit: "$", kind: "number", min: 0, max: 50, step: 0.5, help: "Per order." },
  { path: "mt5.enabled", section: "MetaTrader 5", label: "Use my MT5 account", kind: "boolean", help: "Read positions and equity from the MetaTrader 5 terminal running on this computer. While on, they replace the account size and positions entered here, and only shares your broker offers can be bought. Read-only: nothing is ever traded." },
  { path: "mt5.pollSeconds", section: "MetaTrader 5", label: "Refresh every", unit: "seconds", kind: "integer", min: 2, max: 60, step: 1, help: "How often the live positions update." },
  { path: "mt5.nearLevelAtr", section: "MetaTrader 5", label: "Close-to-stop warning", unit: "× daily range", kind: "number", min: 0, max: 5, step: 0.25, help: "Warn when the price is this close to a stop or target." },
  { path: "mt5.earningsWarningDays", section: "MetaTrader 5", label: "Earnings warning", unit: "days ahead", kind: "integer", min: 0, max: 30, step: 1, help: "Warn when a stock you hold reports this soon." },
  { path: "costs.financingPctPerYear", section: "Costs", label: "Overnight financing", unit: "% a year", kind: "number", min: 0, max: 50, step: 0.1, help: "What a CFD broker charges each night you hold a long position, as a yearly rate on its value. 0 for a normal share account. The MT5 panel shows your broker's rate." },
  { path: "costs.slippagePct", section: "Costs", label: "Slippage", unit: "% per side", kind: "number", min: 0, max: 2, step: 0.01, help: "How much worse than the quoted price fills are assumed to be." },
];

type Tree = Record<string, unknown>;

function isTree(value: unknown): value is Tree {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function readPath(root: unknown, path: string): unknown {
  let node: unknown = root;
  for (const key of path.split(".")) {
    if (Array.isArray(node)) node = node[Number(key)];
    else if (isTree(node)) node = node[key];
    else return undefined;
  }
  return node;
}

/** Current value of every editable field, keyed by path. */
export function fieldValues(config: AppConfig): Record<string, unknown> {
  return Object.fromEntries(SETTING_FIELDS.map((f) => [f.path, readPath(config, f.path)]));
}

/**
 * Older config.json files kept Claude's settings with the page checks and with Trends.
 * They move to its own part; one thoroughness and one number of searches now serve every tab.
 */
export function upgradeOverrides(saved: Tree): Tree {
  const pages = isTree(saved.deepAnalysis) ? { ...saved.deepAnalysis } : {};
  const trends = isTree(saved.trends) ? { ...saved.trends } : {};
  const effort = pages.effort ?? trends.effort;
  const old: Tree = {
    enabled: pages.enabled,
    effort: effort === "xhigh" || effort === "max" ? "high" : effort,
    maxWebSearches: pages.maxWebSearches ?? trends.maxWebSearches,
    standoutMinConviction: pages.standoutMinConviction,
  };
  const claude = Object.fromEntries(Object.entries(old).filter(([, value]) => value !== undefined));
  if (Object.keys(claude).length === 0) return saved;
  for (const key of Object.keys(old)) delete pages[key];
  for (const key of ["effort", "maxWebSearches"]) delete trends[key];
  const ai = isTree(saved.ai) ? saved.ai : {};
  return {
    ...saved,
    ...(isTree(saved.deepAnalysis) ? { deepAnalysis: pages } : {}),
    ...(isTree(saved.trends) ? { trends } : {}),
    ai: { ...ai, claude: { ...claude, ...(isTree(ai.claude) ? ai.claude : {}) } },
  };
}

/** Merges `override` into `base`. Arrays and scalars replace; objects merge key by key. */
export function deepMerge<T>(base: T, override: unknown, path = "config"): T {
  if (!isTree(override)) return override as T;
  if (!isTree(base)) throw new Error(`${path} is not an object in the defaults`);
  const out: Tree = { ...base };
  for (const [key, value] of Object.entries(override)) {
    // Own keys only: "__proto__" or "constructor" must never reach the merged object.
    if (!Object.hasOwn(base, key)) throw new Error(`Unknown setting ${path}.${key}`);
    out[key] = deepMerge((base as Tree)[key], value, `${path}.${key}`);
  }
  return out as T;
}

function checkValue(field: SettingField, value: unknown): unknown {
  switch (field.kind) {
    case "boolean":
      if (typeof value !== "boolean") throw new Error(`${field.label} must be on or off`);
      return value;
    case "choice":
      if (typeof value !== "string" || !(field.choices ?? []).includes(value)) {
        throw new Error(`${field.label} must be one of ${(field.choices ?? []).join(", ")}`);
      }
      return value;
    case "integer":
    case "number": {
      if (typeof value !== "number" || !Number.isFinite(value)) throw new Error(`${field.label} must be a number`);
      if (field.kind === "integer" && !Number.isInteger(value)) throw new Error(`${field.label} must be a whole number`);
      if (field.min !== undefined && value < field.min) throw new Error(`${field.label} must be at least ${field.min}`);
      if (field.max !== undefined && value > field.max) throw new Error(`${field.label} must be at most ${field.max}`);
      return value;
    }
  }
}

/**
 * Folds submitted values into the existing overrides. A field inside an array
 * (e.g. the first target) writes the whole array, taken from the overrides if it
 * is already there and from the effective config otherwise.
 */
export function mergeOverrides(existing: Tree, config: AppConfig, values: Readonly<Record<string, unknown>>): Tree {
  const overrides: Tree = structuredClone(existing);
  for (const [path, raw] of Object.entries(values)) {
    const field = SETTING_FIELDS.find((f) => f.path === path);
    if (field === undefined) throw new Error(`${path} cannot be changed from the dashboard`);
    const value = checkValue(field, raw);

    const keys = path.split(".");
    const last = keys[keys.length - 1] as string;
    const parentKeys = keys.slice(0, -1);
    const index = /^\d+$/.test(last) ? Number(last) : null;

    // Walk to the object that holds the value (or holds the array for indexed paths).
    const holderKeys = index === null ? parentKeys : parentKeys.slice(0, -1);
    let node = overrides;
    for (const key of holderKeys) {
      if (!isTree(node[key])) node[key] = {};
      node = node[key] as Tree;
    }
    if (index === null) {
      node[last] = value;
    } else {
      const arrayKey = parentKeys[parentKeys.length - 1] as string;
      const current = Array.isArray(node[arrayKey]) ? (node[arrayKey] as unknown[]) : readPath(config, parentKeys.join("."));
      if (!Array.isArray(current)) throw new Error(`${path} does not point into a list`);
      const next = [...current];
      next[index] = value;
      node[arrayKey] = next;
    }
  }
  return overrides;
}
