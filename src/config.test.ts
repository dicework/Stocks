import { describe, it } from "node:test";

import { type AppConfig, configFor, DEFAULT_CONFIG, scanSettingsKey, validateConfig } from "./config.ts";
import { equal, throwsMatching } from "./core/testing.ts";

const key = (config: AppConfig, strategy: "momentum" | "dip"): string => scanSettingsKey(config, strategy);
const changed = (patch: Partial<AppConfig>, strategy: "momentum" | "dip"): boolean =>
  key({ ...DEFAULT_CONFIG, ...patch }, strategy) !== key(DEFAULT_CONFIG, strategy);

describe("scanSettingsKey", () => {
  it("changes a list's key only with the settings that shape that list", () => {
    const momentumAccount = { risk: { ...DEFAULT_CONFIG.risk, riskPerTradePct: 2 } };
    const correctionsAccount = { dipRisk: { ...DEFAULT_CONFIG.dipRisk, riskPerTradePct: 5 } };
    const correctionRules = { dip: { ...DEFAULT_CONFIG.dip, minDepthPct: 10 } };
    equal([changed(momentumAccount, "momentum"), changed(momentumAccount, "dip")], [true, false]);
    equal([changed(correctionsAccount, "momentum"), changed(correctionsAccount, "dip")], [false, true]);
    equal([changed(correctionRules, "momentum"), changed(correctionRules, "dip")], [false, true]);
  });

  it("ignores the AIs' and the MT5 link's settings, which never change a list", () => {
    const claude = { ai: { ...DEFAULT_CONFIG.ai, claude: { ...DEFAULT_CONFIG.ai.claude, effort: "high" as const } } };
    const mt5 = { mt5: { ...DEFAULT_CONFIG.mt5, pollSeconds: 10 } };
    for (const strategy of ["momentum", "dip"] as const) equal([changed(claude, strategy), changed(mt5, strategy)], [false, false]);
  });

  it("ignores the search field's settings, so changing them asks for no new scan", () => {
    const search = { search: { ...DEFAULT_CONFIG.search, maxResults: 12 } };
    for (const strategy of ["momentum", "dip"] as const) equal(changed(search, strategy), false);
  });

  it("ignores Claude's own paper account, which is apart from every list", () => {
    const claudePaper = { claudePaper: { ...DEFAULT_CONFIG.claudePaper, maxHoldings: 5 } };
    for (const strategy of ["momentum", "dip"] as const) equal(changed(claudePaper, strategy), false);
  });

  it("changes with shared settings both lists use", () => {
    const screen = { hardFilters: { ...DEFAULT_CONFIG.hardFilters, minPrice: 15 } };
    equal([changed(screen, "momentum"), changed(screen, "dip")], [true, true]);
  });
});

describe("funnel.jevUnsureFrom", () => {
  const withUnsure = (jevUnsureFrom: number, jevFlagProbability = DEFAULT_CONFIG.funnel.jevFlagProbability): AppConfig => ({
    ...DEFAULT_CONFIG,
    funnel: { ...DEFAULT_CONFIG.funnel, jevUnsureFrom, jevFlagProbability },
  });

  it("is 0.3 by default and passes validation", () => {
    equal(DEFAULT_CONFIG.funnel.jevUnsureFrom, 0.3);
    validateConfig(DEFAULT_CONFIG);
    validateConfig(withUnsure(0.69));
  });

  it("must sit below the flag threshold", () => {
    throwsMatching(() => validateConfig(withUnsure(0.7)), /jevUnsureFrom must be above 0 and below/);
    throwsMatching(() => validateConfig(withUnsure(0.9)), /jevUnsureFrom/);
    throwsMatching(() => validateConfig(withUnsure(0.5, 0.5)), /jevUnsureFrom/);
  });

  it("must be a positive number", () => {
    throwsMatching(() => validateConfig(withUnsure(0)), /jevUnsureFrom/);
    throwsMatching(() => validateConfig(withUnsure(-0.1)), /jevUnsureFrom/);
    throwsMatching(() => validateConfig(withUnsure(Number.NaN)), /jevUnsureFrom/);
  });

  it("reaches the Corrections list's settings unchanged", () => {
    equal(configFor(withUnsure(0.4), "dip").funnel.jevUnsureFrom, 0.4);
  });

  it("changes a list's scan key, because it decides which stocks get the hint", () => {
    equal(key(withUnsure(0.4), "momentum") !== key(DEFAULT_CONFIG, "momentum"), true);
  });
});

describe("the two accounts", () => {
  it("are validated each on their own, naming which one is wrong", () => {
    throwsMatching(() => validateConfig({ ...DEFAULT_CONFIG, dipRisk: { ...DEFAULT_CONFIG.dipRisk, leverage: 9 } }), /dipRisk\.leverage/);
    throwsMatching(() => validateConfig({ ...DEFAULT_CONFIG, risk: { ...DEFAULT_CONFIG.risk, equity: 0 } }), /risk\.equity/);
  });

  it("give each list its own account and nothing of the other's", () => {
    const own: AppConfig = { ...DEFAULT_CONFIG, risk: { ...DEFAULT_CONFIG.risk, equity: 3_000 }, dipRisk: { ...DEFAULT_CONFIG.dipRisk, equity: 7_000 } };
    equal([configFor(own, "momentum").risk.equity, configFor(own, "dip").risk.equity], [3_000, 7_000]);
  });
});

describe("gold", () => {
  const withGold = (over: Partial<AppConfig["gold"]>): AppConfig => ({ ...DEFAULT_CONFIG, gold: { ...DEFAULT_CONFIG.gold, ...over } });

  it("does not make the other tabs' scans look outdated", () => {
    equal(key(withGold({ budget: 500 }), "momentum"), key(DEFAULT_CONFIG, "momentum"));
    equal(key(withGold({ budget: 500 }), "dip"), key(DEFAULT_CONFIG, "dip"));
  });

  it("rejects settings that make no sense", () => {
    validateConfig(withGold({ budget: 500 }));
    throwsMatching(() => validateConfig(withGold({ weights: { ...DEFAULT_CONFIG.gold.weights, cash: 0.5 } })), /weights/);
    throwsMatching(() => validateConfig(withGold({ minMarketCap: 2e10 })), /minMarketCap/);
    throwsMatching(() => validateConfig(withGold({ maxPerIndustry: 6 })), /maxPerSector/);
    throwsMatching(() => validateConfig(withGold({ budget: 100 })), /too little/);
    // What may be bought must not be sold at once.
    throwsMatching(() => validateConfig(withGold({ exit: { minGrowthPct: 11, maxShareGrowthPct: 15 } })), /exit.minGrowthPct/);
    throwsMatching(() => validateConfig(withGold({ exit: { minGrowthPct: 0, maxShareGrowthPct: 4 } })), /exit.maxShareGrowthPct/);
  });
});

describe("trends", () => {
  const withTrends = (over: Partial<AppConfig["trends"]>): AppConfig => ({ ...DEFAULT_CONFIG, trends: { ...DEFAULT_CONFIG.trends, ...over } });

  it("does not make the other tabs' scans look outdated", () => {
    equal(key(withTrends({ buyScore: 80 }), "momentum"), key(DEFAULT_CONFIG, "momentum"));
    equal(key(withTrends({ buyScore: 80 }), "dip"), key(DEFAULT_CONFIG, "dip"));
  });

  it("rejects settings that make no sense", () => {
    validateConfig(DEFAULT_CONFIG);
    throwsMatching(() => validateConfig(withTrends({ weights: { ...DEFAULT_CONFIG.trends.weights, growth: 0.5 } })), /weights/);
    throwsMatching(() => validateConfig(withTrends({ passBelow: 70 })), /passBelow/);
    throwsMatching(() => validateConfig(withTrends({ riskPerTradePct: 5 })), /riskPerTradePct/);
    throwsMatching(() => validateConfig(withTrends({ maxPerTheme: 1.5 })), /whole number/);
    throwsMatching(() => validateConfig(withTrends({ minStopPct: 30 })), /minStopPct/);
    const withCodex = (over: object) => ({ ...DEFAULT_CONFIG, ai: { ...DEFAULT_CONFIG.ai, codex: { ...DEFAULT_CONFIG.ai.codex, ...over } } });
    throwsMatching(() => validateConfig(withCodex({ maxWebSearches: 0 })), /ai\.codex\.maxWebSearches/);
    throwsMatching(() => validateConfig(withCodex({ effort: "max" })), /ai\.codex\.effort/);
    // It ends up on a program's command line.
    throwsMatching(() => validateConfig(withCodex({ model: "--sandbox" })), /ai\.codex\.model/);
  });
});

describe("The search field's settings", () => {
  const withSearch = (patch: Partial<AppConfig["search"]>): AppConfig => ({ ...DEFAULT_CONFIG, search: { ...DEFAULT_CONFIG.search, ...patch } });

  it("keep at least one place for each kind of result and never ask outside after one letter", () => {
    validateConfig(withSearch({ maxResults: 3, outsidePlaces: 1, indexPlaces: 1 }));
    throwsMatching(() => validateConfig(withSearch({ maxResults: 2, outsidePlaces: 1, indexPlaces: 1 })), /search\.maxResults/);
    throwsMatching(() => validateConfig(withSearch({ outsidePlaces: 7 })), /search\.outsidePlaces/);
    throwsMatching(() => validateConfig(withSearch({ indexPlaces: 6 })), /search\.indexPlaces/);
    throwsMatching(() => validateConfig(withSearch({ indexPlaces: 0 })), /search\.indexPlaces/);
    throwsMatching(() => validateConfig(withSearch({ outsidePlaces: 0 })), /search\.outsidePlaces/);
    throwsMatching(() => validateConfig(withSearch({ minLetters: 1 })), /search\.minLetters/);
    throwsMatching(() => validateConfig(withSearch({ pauseMs: 0 })), /search\.pauseMs/);
    throwsMatching(() => validateConfig(withSearch({ maxCoinPriceGapPct: Number.NaN })), /search\.maxCoinPriceGapPct/);
  });
});

describe("The settings of Claude's paper account", () => {
  const withPaper = (patch: Partial<AppConfig["claudePaper"]>): AppConfig => ({ ...DEFAULT_CONFIG, claudePaper: { ...DEFAULT_CONFIG.claudePaper, ...patch } });

  it("keep every limit within reason", () => {
    validateConfig(withPaper({ maxHoldings: 3 }));
    throwsMatching(() => validateConfig(withPaper({ riskPerTradePct: 10 })), /claudePaper\.riskPerTradePct/);
    throwsMatching(() => validateConfig(withPaper({ maxOpenRiskPct: 0.5 })), /claudePaper\.maxOpenRiskPct/);
    throwsMatching(() => validateConfig(withPaper({ trailAtr: 1 })), /claudePaper\.trailAtr/);
    throwsMatching(() => validateConfig(withPaper({ maxStopPct: 3 })), /claudePaper\.maxStopPct/);
    throwsMatching(() => validateConfig(withPaper({ maxHoldings: 2.5 })), /claudePaper\.maxHoldings/);
    throwsMatching(() => validateConfig(withPaper({ maxHoldingPct: 120 })), /claudePaper\.maxHoldingPct/);
  });
});

describe("the comparison of two coins", () => {
  it("never lets one day count as unusually high and unusually low", () => {
    const withShare = (pairUnusualPct: number): AppConfig => ({ ...DEFAULT_CONFIG, crypto: { ...DEFAULT_CONFIG.crypto, pairUnusualPct } });
    validateConfig(withShare(49));
    for (const share of [0, 50, Number.NaN]) throwsMatching(() => validateConfig(withShare(share)), /crypto\.pairUnusualPct/);
  });
});
