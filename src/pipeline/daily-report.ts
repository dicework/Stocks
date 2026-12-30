/**
 * The daily report: one page that says what needs attention, in a fixed order, so
 * nothing is missed because nobody looked at the right place that day.
 *
 * It only words what the scan, the labels, the owner's positions and the paper record
 * already say. A pure function with no I/O and no model: Claude never runs for it.
 */

import type { TrendsConfig } from "../config.ts";
import { aiList, aiOf } from "../data/ai.ts";
import type { CompanyFacts } from "../data/types.ts";
import { STAGE_NAMES } from "../engine/theme-stage.ts";
import { THEMES } from "../engine/themes.ts";
import { pointsToCheck } from "../engine/trend-review.ts";
import type { WorldLine } from "../engine/world-rules.ts";
import type { GoldReport } from "../journal/gold-paper.ts";
import type { TrendPaperReport } from "../journal/trend-paper.ts";
import type { PortfolioReport } from "../portfolio/portfolio.ts";
import { type CompanyView, LABEL_NAMES, latestReview, reviewsToFollowUp, type TrendChange, type TrendScan, type TrendView } from "./trends.ts";

const DAY = 86_400_000;

/** What one report leaves behind for the next: one entry per trading day. */
export interface DailyEntry {
  asOfDate: string;
  at: number;
  /** Fast growers outside the lists shown that day, to tell which ones are new. */
  outside: string[];
}

/** What the Gold mines scan of the day found. */
export interface DailyGold {
  scan: { candidates: readonly unknown[]; funnel: ReadonlyArray<{ left: number }>; problems: readonly string[] };
  report: GoldReport;
}

export interface DailyReportInput {
  scan: TrendScan;
  view: TrendView;
  /** Label and stage changes since the report of the trading day before. */
  changes: readonly TrendChange[];
  portfolio: PortfolioReport;
  paper: TrendPaperReport | null;
  /** Fast growers that are in none of the themes; null when the search failed. */
  outside: readonly CompanyFacts[] | null;
  /** Null when that scan failed. */
  gold: DailyGold | null;
  /** What the world rules say; null when those prices were not read. */
  world: WorldLine[] | null;
  /** The report of the trading day before; null for the first one. */
  previous: DailyEntry | null;
  /** This trading day already had a report, so there are no new prices. */
  repeated: boolean;
  now: number;
}

/** The entry to compare with: the newest one for an earlier trading day, so repeating a day loses nothing. */
export function previousEntry(entries: readonly DailyEntry[], asOfDate: string): DailyEntry | null {
  return entries.filter((e) => e.asOfDate < asOfDate).sort((a, b) => b.asOfDate.localeCompare(a.asOfDate))[0] ?? null;
}

/**
 * Fast growers nobody put in a theme, the biggest first. Missing figures leave a
 * company out. Banks, funds and property trusts are too: their "sales" are interest
 * and rents, so a growth rate means something else.
 */
export function outsideThemes(found: readonly CompanyFacts[], rules: TrendsConfig["discovery"]): CompanyFacts[] {
  const known = new Set(THEMES.flatMap((t) => t.symbols));
  const atLeast = (value: number | null, min: number): boolean => value !== null && value >= min;
  return found
    .filter(
      (f) =>
        !known.has(f.providerSymbol) &&
        f.sector !== null &&
        f.sector !== "Finance" &&
        !f.symbol.includes("/") &&
        atLeast(f.salesGrowthQuarterPct, rules.minGrowthPct) &&
        atLeast(f.salesGrowthTtmPct, rules.minGrowthPct) &&
        atLeast(f.revenueTtm, rules.minRevenueTtm) &&
        atLeast(f.marketCap, rules.minMarketCap) &&
        atLeast(f.grossMarginPct, rules.minGrossMarginPct),
    )
    .sort((a, b) => (b.marketCap as number) - (a.marketCap as number));
}

const usd = (x: number): string => `$${x.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const pct = (x: number | null, dp = 0): string => (x === null ? "unknown" : `${x > 0 ? "+" : ""}${x.toFixed(dp)}%`);
const isoDay = (iso: string): string => new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
const day = (ms: number): string => isoDay(new Date(ms).toISOString().slice(0, 10));
const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;
/** A table cell may not hold the character that separates cells. */
const cell = (text: string): string => text.replace(/\|/g, "/").replace(/\s+/g, " ").trim();
const table = (head: string[], rows: string[][]): string[] => [
  `| ${head.join(" | ")} |`,
  `|${head.map(() => "---").join("|")}|`,
  ...rows.map((r) => `| ${r.map(cell).join(" | ")} |`),
];
const named = (c: CompanyView): string => `**${c.symbol}** (${c.facts.name ?? "name unknown"})`;
const missing = (c: CompanyView): string[] => c.conditions.filter((x) => !x.passed).map((x) => x.detail);

function buyLine(c: CompanyView, equity: number): string {
  const plan = c.plan;
  const size =
    plan === null
      ? "no plan, because its daily price swing is unknown"
      : plan.shares === 0
        ? `one share does not fit the risk limits of a ${usd(equity)} account, so the plan is 0 shares`
        : `up to ${plural(plan.shares, "share")} at ${usd(plan.maxEntry)} or less, stop at ${usd(plan.stop)}, which would lose ${usd(plan.riskAmount)}`;
  const counting = c.reviews.filter((r) => r.counts);
  const last = latestReview(counting);
  const checked = last !== null ? `${aiList(counting.map((r) => aiOf(r.review)))} read its news on ${day(last.analyzedAt)}` : "its news has not been checked: ask for a news check before you act";
  return `- **Buy** label: ${named(c)}, score ${c.score.total.toFixed(0)}. Plan: ${size}. ${checked.charAt(0).toUpperCase()}${checked.slice(1)}.`;
}

function attention(input: DailyReportInput, config: TrendsConfig): string[] {
  const { view, now } = input;
  const lines: string[] = [];
  for (const c of view.companies) if (c.label === "sell") lines.push(`- **Sell** label on a stock you own: ${named(c)}. ${c.reasons.join(". ")}.`);
  for (const c of view.companies) if (c.owned && c.label === "unknown") lines.push(`- **No price** for a stock you own: ${named(c)}. ${c.reasons.join(". ")}.`);
  for (const c of view.companies) if (c.owned) for (const w of c.warnings) lines.push(`- ${named(c)}, which you own: ${w}.`);
  for (const c of view.companies) if (c.label === "buy") lines.push(buyLine(c, input.portfolio.equity));
  for (const c of view.companies) {
    if (c.askAgain === null || !(c.owned || c.label === "buy")) continue;
    const points = pointsToCheck(reviewsToFollowUp(c.reviews)).length;
    lines.push(`- Ask for a ${c.reviews.length === 0 ? "" : "new "}news check of ${named(c)}${c.owned ? ", which you own" : ""}: ${c.askAgain}.${points === 0 ? "" : ` Its ${plural(points, '"Get out if" point is', '"Get out if" points are')} checked only then.`}`);
  }
  // Reports move prices most; only the companies something could be done about.
  const soon = view.companies.filter((c) => {
    const date = c.facts.earningsDate;
    return date !== null && date > now && date - now <= config.reviewEveryDays * DAY && (c.owned || c.label === "buy" || nearBuy(c, config));
  });
  for (const c of soon) lines.push(`- ${named(c)} reports its results on ${day(c.facts.earningsDate as number)}${c.owned ? ", and you own it" : ""}.`);
  return lines;
}

function positions(input: DailyReportInput): string[] {
  const { portfolio, view } = input;
  if (portfolio.open.length === 0) return ["You have recorded no purchases on the Trends tab."];
  const label = new Map(view.companies.map((c) => [c.symbol, LABEL_NAMES[c.label]]));
  const room = (p: PortfolioReport["open"][number]): number | null => (p.markPrice === null ? null : (1 - p.stop / p.markPrice) * 100);
  const rows = [...portfolio.open]
    .sort((a, b) => (room(a) ?? -Infinity) - (room(b) ?? -Infinity))
    .map((p) => {
      const left = room(p);
      return [
        p.symbol,
        label.get(p.symbol) ?? "Not in the scan",
        `${p.shares} at ${usd(p.entryPrice)}`,
        p.markPrice === null ? "unknown" : usd(p.markPrice),
        p.markPrice === null ? "unknown" : pct((p.markPrice / p.entryPrice - 1) * 100, 1),
        left === null ? usd(p.stop) : left <= 0 ? `${usd(p.stop)}, reached` : `${usd(p.stop)}, ${left.toFixed(0)}% below the price`,
      ];
    });
  return ["The one closest to its stop comes first.", "", ...table(["Stock", "Label", "Bought", "Now", "Result", "Stop"], rows)];
}

function changed(input: DailyReportInput): string[] {
  const since = input.previous === null ? "This is the first report, so it lists the changes of the last 7 days." : `Since the report for ${isoDay(input.previous.asOfDate)}.`;
  if (input.changes.length === 0) return [since, "", "No label and no theme stage changed."];
  // Themes first: one theme's stage touches every company in it.
  const ordered = [...input.changes].sort((a, b) => Number(a.kind === "company") - Number(b.kind === "company"));
  return [since, "", ...table(["What", "From", "To", "Why"], ordered.map((c) => [c.name, c.from, c.to, c.reason]))];
}

/** One condition short of a Buy; when that is the score, it must be within reach. */
function nearBuy(c: CompanyView, config: TrendsConfig): boolean {
  if (c.label !== "wait" || missing(c).length !== 1) return false;
  return c.score.total >= config.buyScore - config.discovery.nearScorePts || c.worthAsking;
}

function closeToBuy(view: TrendView, config: TrendsConfig): string[] {
  const { show } = config.discovery;
  const near = view.companies.filter((c) => nearBuy(c, config));
  if (near.length === 0) return ["No company is close: each one misses more than one condition, or many points."];
  const rows = near
    .slice(0, show)
    .map((c) => [c.symbol, c.facts.name ?? "", c.score.total.toFixed(0), `${missing(c)[0] ?? ""}${c.worthAsking ? "; a news check could add the missing points" : ""}`]);
  const more = near.length > show ? ["", `${near.length - show} more are on the Trends tab.`] : [];
  return [`${plural(near.length, "company is", "companies are")} one condition away.`, "", ...table(["Stock", "Company", "Score", "What is missing"], rows), ...more];
}

function themes(view: TrendView): string[] {
  return table(
    ["Theme", "Stage", "Typical sales growth", "Stocks in an uptrend", "Against the S&P 500, 6 months"],
    view.themes.map((t) => [
      t.name,
      STAGE_NAMES[t.stage],
      pct(t.growthPct),
      t.breadthPct === null ? "unknown" : `${t.breadthPct.toFixed(0)}%`,
      t.excessLongPct === null ? "unknown" : `${t.excessLongPct > 0 ? "+" : ""}${t.excessLongPct.toFixed(0)} points`,
    ]),
  );
}

function outsideLists(input: DailyReportInput, rules: TrendsConfig["discovery"]): string[] {
  const { outside, previous } = input;
  if (outside === null) return ["The search failed today, so this check was not done."];
  if (outside.length === 0) return ["No company outside the lists passed the search."];
  const isNew = (f: CompanyFacts): boolean => previous !== null && !previous.outside.includes(f.providerSymbol);
  const fresh = outside.filter(isNew);
  const shown = [...fresh, ...outside.filter((f) => !isNew(f))].slice(0, rules.show);
  const industries = new Map<string, number>();
  for (const f of outside) if (f.industry !== null) industries.set(f.industry, (industries.get(f.industry) ?? 0) + 1);
  const groups = [...industries].filter(([, n]) => n >= rules.groupFrom).sort((a, b) => b[1] - a[1]);
  return [
    `${plural(outside.length, "company", "companies")} with sales growing ${rules.minGrowthPct}% or more, in an uptrend, but in none of the 8 themes${previous === null ? "" : `; ${fresh.length} new since the last report`}. They are not scored. Growth can also come from buying another company.`,
    "",
    ...table(
      ["Stock", "Company", "Industry", "Sales growth", "Company value"],
      shown.map((f) => [`${f.symbol}${isNew(f) ? " (new)" : ""}`, f.name ?? "", f.industry ?? "", pct(f.salesGrowthQuarterPct), `$${((f.marketCap as number) / 1e9).toFixed(1)}B`]),
    ),
    ...(groups.length === 0 ? [] : ["", `Several in one industry can mean a new theme: ${groups.map(([name, n]) => `${name} (${n})`).join(", ")}.`]),
  ];
}

function paperRecord(paper: TrendPaperReport | null, config: TrendsConfig): string[] {
  if (paper === null) return ["The paper record has not started."];
  const { stake, currency } = config.example;
  const money = (returnPct: number): string => (stake * (1 + returnPct / 100)).toLocaleString("en-GB", { style: "currency", currency });
  const row = (name: string, r: { returnPct: number; drawdownPct: number }): string[] => [name, pct(r.returnPct, 1), `${r.drawdownPct.toFixed(1)}%`, money(r.returnPct)];
  const start = stake.toLocaleString("en-GB", { style: "currency", currency, maximumFractionDigits: 0 });
  return [
    `Simulated money, started on ${day(paper.startedAt)}, ${plural(paper.sessions, "trading day")} so far. ${paper.trades.length} of the ${paper.tradesNeeded} finished trades needed before it says anything. It holds ${plural(paper.holdings.length, "stock")}.`,
    "",
    ...table(["", "Result", "Biggest fall", `${start} would be`], [row("Following the labels", paper.paper), row("S&P 500 fund", paper.market), row("Nasdaq-100 fund", paper.growth)]),
    "",
    `The ${start} column only scales the percentages. It assumes your broker sells parts of a share and has no minimum fee, and it leaves out dividends and the dollar's moves.`,
  ];
}

function goldMines(gold: DailyGold | null): string[] {
  if (gold === null) return ["The scan failed today, so this part was not updated."];
  const { report, scan } = gold;
  const listed = (side: "buy" | "sell"): string[] => report.orders.flatMap((o) => (o.side === side ? [o.side === "sell" ? `${o.symbol} (${o.reason})` : `${o.symbol} (${o.name ?? "name unknown"})`] : []));
  const [buys, sells] = [listed("buy"), listed("sell")];
  const { total } = report;
  const money = (x: number): string => `$${Math.round(x).toLocaleString("en-US")}`;
  const result =
    total === null
      ? ["Nothing has been bought yet, so there is no result."]
      : [
          `Holds ${plural(report.open.length, "company", "companies")}, sold ${report.sold.length}. ${report.seasoned} of the ${report.needed} picks needed before it says anything were sold or held for a year.`,
          "",
          ...table(
            ["", "Put in", "Now", "Result"],
            [
              ["The picks", money(total.invested), money(total.value), pct(total.returnPct, 1)],
              ["The same money in an S&P 500 fund", money(total.invested), money(total.indexValue), pct(total.indexReturnPct, 1)],
            ],
          ),
          ...(report.withoutBest === null ? [] : ["", `Without ${report.best ?? "the best one"}, the best pick so far, the result is ${pct(report.withoutBest.returnPct, 1)}.`]),
        ];
  return [
    `Simulated money only: small, equal stakes in smaller companies that could grow many times over. ${plural(scan.candidates.length, "company passes", "companies pass")} every rule, out of ${(scan.funnel[0]?.left ?? 0).toLocaleString("en-US")}.`,
    "",
    ...result,
    ...(sells.length === 0 ? [] : ["", `Planned sales at the next open: ${sells.join(", ")}.`]),
    ...(buys.length === 0 ? [] : ["", `Planned purchases at the next open: ${buys.join(", ")}.`]),
  ];
}

/** One decimal for a small move, so that 19.6% does not read as the 20% that counts as big. */
const moved = (l: WorldLine): string => (l.yearChange === null ? "change unknown" : l.unit === "points" ? `${l.yearChange > 0 ? "+" : ""}${l.yearChange.toFixed(1)} points in a year, to ${l.value.toFixed(1)}%` : `${pct(l.yearChange, l.direction === null ? 1 : 0)} in a year`);

function worldRules(world: WorldLine[] | null): string[] {
  if (world === null || world.length === 0) return ["Those prices could not be read today."];
  const big = world.filter((l) => l.direction !== null);
  const calm = world.filter((l) => l.direction === null);
  const lines = big.map((l) => {
    const says = l.effects.map((e) => `Usually ${e.effect} ${e.group}${e.yours.length === 0 ? "" : ` (**you own ${e.yours.join(", ")}**)`}.`);
    return `- **${l.name}**: ${moved(l)}. ${[...says, ...(l.knockOn === null ? [] : [l.knockOn])].join(" ") || "No rule is reliable enough here."}`;
  });
  return [
    ...(lines.length === 0 ? ["Nothing moved enough in a year for the rules to say anything."] : lines),
    ...(calm.length === 0 ? [] : ["", `No big move: ${calm.map((l) => `${l.name} (${moved(l)})`).join(", ")}.`]),
    "",
    "Background only. Share prices usually react within the same month, so this is no reason to buy or sell, and it changes no label.",
  ];
}

/** The whole report as Markdown. */
export function dailyReport(input: DailyReportInput, config: TrendsConfig): string {
  const { scan, view } = input;
  const count = (label: CompanyView["label"]): string => `${view.companies.filter((c) => c.label === label).length} ${LABEL_NAMES[label]}`;
  const urgent = attention(input, config);
  const market =
    `The S&P 500 is ${Math.abs(scan.market.pctFromSma).toFixed(1)}% ${scan.market.pctFromSma >= 0 ? "above" : "below"} its 200-day average` +
    (scan.market.regime === "defensive" ? ", so every new position is planned at half size." : ".");
  const problems = [...scan.problems, ...(input.gold?.scan.problems ?? []).map((p) => `Gold mines: ${p}`)];
  const section = (title: string, lines: string[]): string[] => ["", `## ${title}`, "", ...lines];
  return [
    `# Daily report, ${day(input.now)}`,
    "",
    `Prices from the close of ${isoDay(scan.asOfDate)}. ${view.companies.length} companies: ${(["buy", "wait", "pass", "hold", "sell"] as const).map(count).join(", ")}. ${market}`,
    ...(input.repeated ? ["", "**No new trading day since the last report**, so the prices are the same."] : []),
    ...section("1. Needs your attention", urgent.length === 0 ? ["Nothing today."] : urgent),
    ...section("2. Your positions", positions(input)),
    ...section("3. What changed", changed(input)),
    ...section("4. Closest to a Buy", closeToBuy(view, config)),
    ...section("5. Themes", themes(view)),
    ...section("6. Fast growers outside the lists", outsideLists(input, config.discovery)),
    ...section("7. Paper record", paperRecord(input.paper, config)),
    ...section("8. Gold mines, on paper", goldMines(input.gold)),
    ...section("9. Problems with the data", problems.length === 0 ? ["None."] : problems.map((p) => `- ${p}`)),
    // Last, so the numbers the morning message goes by stay the same.
    ...section("10. The world now", worldRules(input.world)),
    "",
    "The labels come from fixed rules that are not proven yet. This is not investment advice, and nothing was bought or sold.",
    "",
  ].join("\n");
}
