/**
 * Claude's own month of paper trading, with pretend money. Claude runs this; it never places an order.
 *
 * Usage: node src/cli/claude-paper.ts look                 what there is to choose from; saves nothing
 *        node src/cli/claude-paper.ts start                opens the account, once, while the US market is open
 *        node src/cli/claude-paper.ts check                prices, stops and the result so far
 *        node src/cli/claude-paper.ts decide <file.json>   the same, then sells and buys what the file says
 *
 * The file is a list: {"action":"buy","symbol":"NASDAQ:NVDA","why":"…","plan":"…","sources":["https://…"]}
 * or {"action":"sell","symbol":"COIN:ETH","why":"…"}.
 */

import { readFileSync } from "node:fs";

import { type Decision, lookForClaude, type RunResult, runClaudePaper, startClaudePaper } from "../app-claude-paper.ts";
import { cryptoState, loadCryptoScan } from "../app-crypto.ts";
import { dayText } from "../core/coin-history.ts";
import { CryptoData } from "../data/crypto.ts";
import { TradingViewProvider } from "../data/tradingview.ts";
import { type ClaudePaper, claudeResult } from "../journal/claude-paper.ts";
import type { Candidate } from "../pipeline/scan.ts";
import { loadConfig, loadEnv } from "../settings.ts";
import { assertNotRunningElsewhere } from "../store/lock.ts";

const say = (line = ""): void => console.log(line);
const money = (x: number): string => `$${x.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const price = (x: number): string => (x >= 1 ? money(x) : `$${x.toPrecision(4)}`);
const pct = (x: number): string => `${x >= 0 ? "+" : ""}${x.toFixed(2)}%`;
const day = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

function readDecisions(file: string | undefined): Decision[] {
  if (file === undefined) throw new Error("give the file with the decisions");
  const list = JSON.parse(readFileSync(file, "utf8")) as unknown;
  if (!Array.isArray(list)) throw new Error("the file must hold a list of decisions");
  return list.map((x, i): Decision => {
    const d = x as Record<string, unknown>;
    const text = (key: string): string => {
      const v = d[key];
      if (typeof v !== "string" || v.trim() === "") throw new Error(`decision ${i + 1}: "${key}" is missing`);
      return v.trim();
    };
    if (d.action === "sell") return { action: "sell", symbol: text("symbol"), why: text("why") };
    if (d.action !== "buy") throw new Error(`decision ${i + 1}: action must be buy or sell`);
    if (!Array.isArray(d.sources) || !d.sources.every((s) => typeof s === "string")) throw new Error(`decision ${i + 1}: "sources" must be a list of addresses`);
    return { action: "buy", symbol: text("symbol"), why: text("why"), plan: text("plan"), sources: d.sources as string[] };
  });
}

function printAccount({ paper, mood, events, problems }: RunResult): void {
  const r = claudeResult(paper);
  const today = Math.floor((Date.now() - paper.startedAt) / 86_400_000) + 1;
  say(`Day ${today}: ${day(paper.startedAt)} to ${day(paper.endsAt)}${Date.now() >= paper.endsAt ? ", the month is over" : ""}`);
  say(`US market: ${mood.stocksOpen ? "open" : "closed now"}, ${mood.stocksWeak ? "below" : "above"} its 200-day average. Bitcoin: ${mood.coinsWeak ? "below" : "above"} its 200-day average.`);
  say(`\nAccount ${money(r.equity)} (${pct(r.returnPct)}), cash ${money(paper.cash)}, at risk at the stops ${r.openRiskPct.toFixed(2)}%, deepest fall ${r.deepestFallPct.toFixed(2)}%`);
  say(`Same money in the S&P 500: ${pct(r.spyPct)}. In Bitcoin: ${pct(r.btcPct)}. Finished trades: ${r.won} won, ${r.lost} lost.`);
  if (events.length > 0) say(`\nWHAT HAPPENED NOW\n${events.map((e) => `- ${e}`).join("\n")}`);
  if (problems.length > 0) say(`\nPROBLEMS\n${problems.map((e) => `- ${e}`).join("\n")}`);
  say(paper.holdings.length > 0 ? "\nHOLDINGS" : "\nHOLDINGS: none, all cash");
  for (const h of paper.holdings) {
    const value = h.shares * h.price;
    say(`- ${h.symbol} ${h.name ?? ""}: ${h.shares} at ${price(h.entryPrice)} since ${h.entryDay}, now ${price(h.price)} = ${money(value)} (${pct((value / h.paid - 1) * 100)}), stop ${price(h.stop)}`);
    say(`  why: ${h.why}\n  plan: ${h.plan}`);
  }
  printTrades(paper);
}

function printTrades(paper: ClaudePaper): void {
  if (paper.trades.length === 0) return;
  say("\nSOLD");
  for (const t of paper.trades) say(`- ${t.exitDay} ${t.symbol}: ${price(t.entryPrice)} to ${price(t.exitPrice)}, ${money(t.profit)} (${pct(t.profitPct)}), by ${t.by}: ${t.why}`);
}

function printList(title: string, list: readonly Candidate[], most: number): void {
  say(`\n${title}`);
  for (const c of list.filter((x) => x.decision.status !== "avoid").slice(0, most)) {
    const { providerSymbol, name, industry, earningsDate: results } = c.fundamentals;
    say(`- [${c.decision.status}] ${providerSymbol} ${name ?? ""} (${industry ?? "?"}), chart ${c.technical.score.toFixed(0)}/100, results ${results === null ? "date unknown" : day(results)}: ${c.decision.reasons.slice(0, 2).join("; ")}`);
  }
}

async function look(provider: TradingViewProvider): Promise<void> {
  const config = loadConfig();
  const { momentum, dip, trends, problems } = await lookForClaude(provider, config);
  say(`Prices to the close of ${momentum.asOfDate}. S&P 500: ${momentum.market.regime}, ${pct(momentum.market.pctFromSma)} from its ${momentum.market.smaPeriod}-day average`);
  printList("MOMENTUM: stocks in a clean uptrend", momentum.candidates, 15);
  printList("CORRECTIONS: good stocks after a fall", dip.candidates, 10);
  say("\nTRENDS: long-term themes, best scores");
  say(trends.themes.map((t) => `${t.name}: ${t.stage}`).join(", "));
  for (const c of [...trends.companies].sort((a, b) => b.score.total - a.score.total).slice(0, 15)) {
    say(`- [${c.label}] ${c.facts.providerSymbol} ${c.facts.name ?? ""} (${c.theme ?? "no theme"}), ${c.score.total.toFixed(0)}/100, news check ${c.reviewCounts ? "counts" : "none that counts"}`);
  }
  const coins = loadCryptoScan();
  if (coins !== null) {
    const state = cryptoState(config) as { strategies: Array<{ id: string; traderName: string; signals: unknown }> };
    say(`\nCRYPTO: the trader's strategies at the ${dayText(coins.day)} close`);
    for (const s of state.strategies) say(`- ${s.id} ${s.traderName}: ${JSON.stringify(s.signals).slice(0, 260)}`);
  }
  for (const p of problems) say(`problem: ${p}`);
}

async function main(): Promise<void> {
  loadEnv();
  assertNotRunningElsewhere();
  const [command, file] = process.argv.slice(2);
  const provider = new TradingViewProvider();
  const sources = { stocks: provider, coins: new CryptoData() };
  try {
    if (command === "look") await look(provider);
    else if (command === "start") printAccount(await startClaudePaper(sources, loadConfig(), Date.now()));
    else if (command === "check") printAccount(await runClaudePaper(sources, loadConfig(), [], Date.now()));
    else if (command === "decide") printAccount(await runClaudePaper(sources, loadConfig(), readDecisions(file), Date.now()));
    else throw new Error("say what to do: look, start, check or decide <file.json>");
  } finally {
    await provider.close();
  }
}

main().catch((error: unknown) => {
  console.error(`The paper account stopped: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
