/**
 * What the Gold mines tab does: search the smaller US companies, rank the ones that pass
 * every rule, and move the paper record forward. The rules live in engine/gold.ts and
 * journal/gold-paper.ts; this file loads, saves and puts them in order. No model, no orders.
 */

import type { AppConfig } from "./config.ts";
import type { Bar } from "./core/indicators.ts";
import type { CompanyDataProvider, MarketDataProvider, SmallCompanyProvider } from "./data/types.ts";
import { brokenReasons, findGold, type FunnelStep, type GoldCandidate } from "./engine/gold.ts";
import { THEMES } from "./engine/themes.ts";
import { advanceGold, emptyGoldPaper, type GoldPaper, type GoldReport, goldReport, goldSymbols, placeGoldOrders } from "./journal/gold-paper.ts";
import { mapLimit, newYorkDate } from "./pipeline/scan.ts";
import { paths, readJson, writeJsonAtomic } from "./store/files.ts";

export type GoldProvider = SmallCompanyProvider & CompanyDataProvider & Pick<MarketDataProvider, "history">;

const GOLD_SCAN_VERSION = 1;

export interface GoldScan {
  version: number;
  asOfDate: string;
  generatedAt: number;
  /** The index's price change over the last year, in percent. */
  indexYearPct: number;
  funnel: FunnelStep[];
  candidates: GoldCandidate[];
  problems: string[];
}

/** The latest search; null when there is none or an older version of the app made it. */
export function loadGoldScan(): GoldScan | null {
  const scan = readJson<GoldScan | null>(paths.goldScan, null);
  return scan !== null && scan.version === GOLD_SCAN_VERSION ? scan : null;
}

const loadGoldPaper = (): GoldPaper | null => readJson<GoldPaper | null>(paths.goldPaper, null);
const errorMessage = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** Searches, works out what broke, and moves the paper record forward. Pure except for the provider. */
export async function searchGold(config: AppConfig, provider: GoldProvider, paper: GoldPaper, now: () => number, log: (message: string) => void): Promise<{ scan: GoldScan; paper: GoldPaper }> {
  const { gold, costs } = config;
  const { benchmark } = config.technical;
  const problems: string[] = [];

  log("Reading the figures of the smaller US companies");
  const waiting = goldSymbols(paper);
  const heldSymbols = paper.picks.filter((p) => p.exit === null).map((p) => p.providerSymbol);
  const [search, index, heldFacts] = await Promise.all([provider.smallCompanies(gold, benchmark), provider.history(benchmark, config.historyBars), provider.companies(heldSymbols)]);
  // Without either nothing can be compared with the market.
  if (search.indexYearPct === null) throw new Error("the market's yearly change is missing, so nothing can be ranked");
  const lastBar = index[index.length - 1];
  if (lastBar === undefined) throw new Error(`no prices for ${benchmark}`);
  if (search.found > search.companies.length) problems.push(`Only ${search.companies.length} of ${search.found} companies were read, the biggest first`);

  const histories = new Map<string, readonly Bar[]>();
  if (waiting.length > 0) log(`Reading the prices of ${waiting.length} picks`);
  await mapLimit(waiting, 8, async (symbol) => {
    try {
      histories.set(symbol, await provider.history(symbol, config.historyBars));
    } catch (error) {
      problems.push(`${symbol}: ${errorMessage(error)}`);
    }
  });

  const known = new Set(heldFacts.map((f) => f.providerSymbol));
  for (const s of heldSymbols) if (!known.has(s)) problems.push(`${s}: the data source no longer knows this ticker`);
  const broken = new Map(
    heldFacts.flatMap((f) => {
      const reasons = brokenReasons(f, gold.exit);
      return reasons.length === 0 ? [] : [[f.symbol, reasons.join(". ")] as const];
    }),
  );

  const { candidates, funnel } = findGold(search.companies, search.indexYearPct, gold);
  const at = now();
  const next = placeGoldOrders(advanceGold(paper, histories, index, gold, costs), candidates, broken, gold, at);
  return {
    scan: { version: GOLD_SCAN_VERSION, asOfDate: newYorkDate(lastBar.time), generatedAt: at, indexYearPct: search.indexYearPct, funnel, candidates, problems },
    paper: next,
  };
}

export async function runGoldScan(config: AppConfig, provider: GoldProvider, log: (message: string) => void): Promise<{ scan: GoldScan; report: GoldReport }> {
  const { scan, paper } = await searchGold(config, provider, loadGoldPaper() ?? emptyGoldPaper(Date.now()), Date.now, log);
  writeJsonAtomic(paths.goldScan, scan);
  writeJsonAtomic(paths.goldPaper, paper);
  log(`${scan.candidates.length} of ${scan.funnel[0]?.left ?? 0} companies pass every rule`);
  for (const p of scan.problems) log(p);
  return { scan, report: goldReport(paper, config.gold) };
}

/** Everything the Gold mines tab shows. */
export function goldState(config: AppConfig): unknown {
  const paper = loadGoldPaper();
  const themes = Object.fromEntries(THEMES.flatMap((t) => t.symbols.map((s) => [s, t.name])));
  const scan = loadGoldScan();
  return {
    scan: scan === null ? null : { ...scan, candidates: scan.candidates.map((c) => ({ ...c, theme: themes[c.facts.providerSymbol] ?? null })) },
    paper: paper === null ? null : goldReport(paper, config.gold),
    settings: config.gold,
  };
}
