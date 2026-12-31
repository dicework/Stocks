/**
 * Local dashboard server.
 *
 * Listens on 127.0.0.1 only. The POST endpoints use up the owner's Claude plan, so they also
 * require a custom header: a page on another site can submit a form to localhost,
 * but it cannot attach a custom header without a CORS preflight, which this
 * server never approves.
 *
 * Usage: npm run server   then open http://127.0.0.1:8787
 */

import { existsSync, readFileSync, statSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { join } from "node:path";

import {
  loadFollowUp,
  loadJournal,
  loadPortfolio,
  loadReviews,
  recordPurchase,
  recordSale,
  refreshFollowUp,
  refreshJournal,
  refreshPortfolioPrices,
  removePurchase,
  runDailyScan,
  runDeepReview,
} from "../app.ts";
import { goldState, runGoldScan } from "../app-gold.ts";
import { heldState } from "../app-held.ts";
import { coinsOnList, stocksOnLists } from "../app-search.ts";
import { recordTrendPurchase, recordTrendSale, removeTrendPurchase, reviewCompany, runTrendsScan, trendsState, writeSummary } from "../app-trends.ts";
import { type AppConfig, configFor, scanSettingsKey, type Strategy } from "../config.ts";
import { type AiName, aiList, isAiName } from "../data/ai.ts";
import { type AiLogins, createAiLogins } from "../data/ai-login.ts";
import { planUsage } from "../data/claude-code.ts";
import { mt5InUse } from "../data/mt5.ts";
import { TradingViewProvider } from "../data/tradingview.ts";
import { summarizeFollowUp } from "../journal/followup.ts";
import { journalReport } from "../journal/report.ts";
import type { AiClient, AiFailure } from "../pipeline/ask-ais.ts";
import { type BatchProgress, pickForReview, REVIEW_CONCURRENCY, reviewInBatches } from "../pipeline/review.ts";
import { SCAN_VERSION, type ScanResult } from "../pipeline/scan.ts";
import type { AccountView } from "../portfolio/mt5.ts";
import { portfolioReport } from "../portfolio/portfolio.ts";
import {
  apiKeyStatus,
  type Clients,
  createClients,
  isApiKeyName,
  loadConfig,
  loadEnv,
  PROJECT_ROOT,
  saveApiKeys,
  saveSettingValues,
  testApiKey,
} from "../settings.ts";
import { fieldValues, SETTING_FIELDS } from "../settings/editable.ts";
import { readJson, strategyPaths, writeJsonAtomic } from "../store/files.ts";
import { claimLock, LOCK_HEARTBEAT_MS, refreshLock, releaseLock } from "../store/lock.ts";
import { CryptoService } from "./crypto.ts";
import { Mt5Service } from "./mt5.ts";
import { SearchService } from "./search.ts";

const HOST = "127.0.0.1";
const ACTION_HEADER = "x-advisor-action";
const NO_AI = "Log in to Claude or Codex first: press either one at the top of the page";

interface Job {
  kind: "scan" | "journal" | "deep" | "deep-batch" | "trends" | "trend-review" | "trend-summary" | "gold" | "crypto" | "crypto-backtest";
  /** The list a scan or review job is about; momentum for every other job. */
  strategy: Strategy;
  /** The stock under review, for deep and trend-review jobs. */
  symbol: string | null;
  /** Every stock a deep-batch job will review, in order. */
  queue: string[];
  /** How a deep-batch job is going; null for other jobs. */
  progress: BatchProgress | null;
  /** The AIs doing the job, for the jobs that ask one. */
  ais: AiName[];
  /** The AIs that gave no answer while the other one did, once the job is done. */
  failed: AiFailure[];
  /** Set by the Stop button: a batch starts no new reviews. */
  stopRequested: boolean;
  running: boolean;
  startedAt: number;
  finishedAt: number | null;
  log: string[];
  error: string | null;
}

let job: Job | null = null;

function send(res: ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body);
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(text);
}

/** Reads a small JSON request body; anything over 4 KB is not a legitimate request here. */
function readBody(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > 4096) {
        reject(new Error("request body too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      try {
        resolve(chunks.length === 0 ? {} : JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch {
        reject(new Error("request body is not valid JSON"));
      }
    });
    req.on("error", reject);
  });
}

function numberField(body: Record<string, unknown>, name: string): number {
  const value = body[name];
  if (typeof value !== "number" || !Number.isFinite(value)) throw new Error(`${name} must be a number`);
  return value;
}

/** The list a request is about; requests that name none are about the momentum list. */
function strategyField(body: Record<string, unknown>): Strategy {
  const value = body.strategy ?? "momentum";
  if (value !== "momentum" && value !== "dip") throw new Error("strategy must be momentum or dip");
  return value;
}

function stringField(body: Record<string, unknown>, name: string): string {
  const value = body[name];
  if (typeof value !== "string" || value.trim() === "") throw new Error(`${name} is required`);
  return value.trim();
}

function startJob(
  kind: Job["kind"],
  symbol: string | null,
  work: (log: (m: string) => void, self: Job) => Promise<void>,
  queue: string[] = [],
  strategy: Strategy = "momentum",
): Job {
  const current: Job = {
    kind,
    strategy,
    symbol,
    queue,
    progress: null,
    ais: [],
    failed: [],
    stopRequested: false,
    running: true,
    startedAt: Date.now(),
    finishedAt: null,
    log: [],
    error: null,
  };
  job = current;
  const log = (m: string): void => {
    current.log.push(m);
  };
  work(log, current)
    .catch((error: unknown) => {
      current.error = error instanceof Error ? error.message : String(error);
    })
    .finally(() => {
      current.running = false;
      current.finishedAt = Date.now();
    });
  return current;
}

/** Latest change to either settings file on disk, so the server knows to reload. */
function settingsChangedAt(): number {
  const times = ["config.json", ".env"]
    .map((f) => join(PROJECT_ROOT, f))
    .filter((f) => existsSync(f))
    .map((f) => statSync(f).mtimeMs);
  return times.length === 0 ? 0 : Math.max(...times);
}

/** When the settings that shape a scan last changed. A saved API key does not change the list. */
function configChangedAt(): number {
  const file = join(PROJECT_ROOT, "config.json");
  return existsSync(file) ? statSync(file).mtimeMs : 0;
}

function settingsPayload(config: AppConfig): unknown {
  const values = fieldValues(config);
  return {
    fields: SETTING_FIELDS.map((f) => ({ ...f, value: values[f.path] })),
    keys: apiKeyStatus(),
  };
}

const scanCache = new Map<Strategy, { mtime: number; scan: ScanResult | null }>();

/** A list's latest scan, parsed again only when the file changes; the live view asks for it every few seconds. */
function latestScan(strategy: Strategy = "momentum"): ScanResult | null {
  const file = strategyPaths(strategy).latestScan;
  const mtime = existsSync(file) ? statSync(file).mtimeMs : 0;
  let cached = scanCache.get(strategy);
  if (cached?.mtime !== mtime) {
    cached = { mtime, scan: readJson<ScanResult | null>(file, null) };
    scanCache.set(strategy, cached);
  }
  return cached.scan;
}

/** A scan of an older shape does not match what the page expects; the page asks for a new one. */
function current(scan: ScanResult | null): ScanResult | null {
  return scan !== null && scan.version === SCAN_VERSION ? scan : null;
}

/** What both lists know about each stock, so a held stock bought from either list gets its chart and news context. */
function contextScan(): ScanResult | null {
  const momentum = current(latestScan("momentum"));
  const dip = current(latestScan("dip"));
  if (momentum === null || dip === null) return momentum ?? dip;
  const known = new Set(momentum.candidates.map((c) => c.fundamentals.symbol));
  return { ...momentum, candidates: [...momentum.candidates, ...dip.candidates.filter((c) => !known.has(c.fundamentals.symbol))] };
}

/**
 * Whether settings that shape this list changed after its scan. A scan made before
 * scans carried their key is judged by the settings file's time instead.
 */
function settingsChangedSince(scan: ScanResult | null, config: AppConfig, strategy: Strategy): boolean {
  if (scan === null) return false;
  if (scan.settingsKey !== undefined) return scan.settingsKey !== scanSettingsKey(config, strategy);
  return configChangedAt() > (scan.startedAt ?? scan.generatedAt);
}

function listState(config: AppConfig, strategy: Strategy): unknown {
  const scan = latestScan(strategy);
  const files = strategyPaths(strategy);
  return {
    scan: current(scan),
    scanOutdated: scan !== null && current(scan) === null,
    settingsChanged: settingsChangedSince(current(scan), config, strategy),
    journal: journalReport(loadJournal(config, strategy), configFor(config, strategy).risk),
    backtest: readJson<unknown>(files.backtest, null),
    portfolio: portfolioReport(loadPortfolio(config, strategy)),
    jevFollowUp: summarizeFollowUp(loadFollowUp().lists[strategy], configFor(config, strategy).funnel),
  };
}

function state(config: AppConfig, clients: Clients, mt5: Mt5Service): unknown {
  return {
    ...(listState(config, "momentum") as object),
    dip: listState(config, "dip"),
    mt5: mt5.view(contextScan()),
    settings: {
      jevEnabled: clients.jev !== null,
      ais: clients.ais.map((a) => a.name),
      claudeUsage: planUsage(),
      notes: clients.notes,
      risk: config.risk,
      dipRisk: config.dipRisk,
      funnel: config.funnel,
      news: config.news,
      dip: config.dip,
      hardFilters: config.hardFilters,
      mt5: { enabled: mt5InUse(config), pollSeconds: config.mt5.pollSeconds },
      financingPctPerYear: config.costs.financingPctPerYear,
    },
    job,
  };
}

/** The AIs a job can use now: switched on, on this computer and signed in. */
async function readyAis(clients: Clients, logins: AiLogins): Promise<AiClient[]> {
  const states = await Promise.all(clients.ais.map((a) => logins.status(a.name)));
  return clients.ais.filter((_, i) => states[i]?.state === "in");
}

/** Starts a job that asks `ais`, unless another one started while their logins were being checked. */
function startAiJob(res: ServerResponse, ais: readonly AiClient[], start: () => Job): void {
  if (ais.length === 0) {
    send(res, 503, { error: NO_AI });
    return;
  }
  if (job?.running) {
    send(res, 409, { error: "Something is already running; wait for it to finish" });
    return;
  }
  const started = start();
  started.ais = ais.map((a) => a.name);
  send(res, 202, { job: started });
}

/** Runs one piece of work with its own data connection, which is always closed again. */
async function withProvider(work: (provider: TradingViewProvider) => Promise<unknown>): Promise<void> {
  const provider = new TradingViewProvider({ concurrency: 8 });
  try {
    await work(provider);
  } finally {
    await provider.close();
  }
}

/** The Trends tab's actions: the owner's positions there change at once, the rest run as a job. */
async function trendsAction(action: string, body: Record<string, unknown>, config: AppConfig, clients: Clients, logins: AiLogins, res: ServerResponse): Promise<void> {
  try {
    if (action === "buy") {
      recordTrendPurchase(config, {
        symbol: stringField(body, "symbol"),
        shares: numberField(body, "shares"),
        entryPrice: numberField(body, "entryPrice"),
        ...(body.stop === undefined ? {} : { stop: numberField(body, "stop") }),
      });
    } else if (action === "sell") {
      recordTrendSale(config, stringField(body, "id"), numberField(body, "exitPrice"));
    } else if (action === "remove") {
      removeTrendPurchase(config, stringField(body, "id"));
    } else if (action === "scan" || action === "review" || action === "summary") {
      if (job?.running) {
        send(res, 409, { error: "Something is already running; wait for it to finish" });
        return;
      }
      if (action === "scan") {
        send(res, 202, { job: startJob("trends", null, (log) => withProvider((provider) => runTrendsScan(config, provider, log))) });
        return;
      }
      if (action === "summary") {
        const ais = await readyAis(clients, logins);
        startAiJob(res, ais, () => startJob("trend-summary", null, (log) => writeSummary(ais, config, log).then(() => undefined)));
        return;
      }
      const symbol = stringField(body, "symbol").toUpperCase();
      if (!/^[A-Z0-9.\-]{1,12}$/.test(symbol)) throw new Error("symbol is required");
      const ais = await readyAis(clients, logins);
      startAiJob(res, ais, () =>
        startJob("trend-review", symbol, (log, self) =>
          withProvider(async (provider) => {
            self.failed = (await reviewCompany(symbol, ais, provider, config, log)).failed;
          }),
        ),
      );
      return;
    } else {
      send(res, 404, { error: "not found" });
      return;
    }
  } catch (error) {
    send(res, 400, { error: error instanceof Error ? error.message : String(error) });
    return;
  }
  send(res, 200, { ok: true });
}

async function main(): Promise<void> {
  loadEnv();
  // Read after .env is loaded, so a PORT line there takes effect.
  const port = Number(process.env.PORT ?? 8787);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new Error(`PORT must be a whole number from 1 to 65535, got ${process.env.PORT}`);
  }
  // The data may be shared with other computers through a synced folder; only one may write it.
  let lock = claimLock();
  const heartbeat = setInterval(() => {
    // A failed beat must not stop the server; the next one tries again well before the claim goes stale.
    try {
      lock = refreshLock(lock);
    } catch (error) {
      console.error(`Could not refresh the lock: ${error instanceof Error ? error.message : String(error)}`);
    }
  }, LOCK_HEARTBEAT_MS);
  // Replaced when settings are saved from the dashboard; running jobs keep the
  // config they started with.
  let config = loadConfig();
  let clients = createClients(config);
  let loadedAt = settingsChangedAt();
  const mt5 = new Mt5Service(config);
  const crypto = new CryptoService({
    config: () => config,
    busy: () => job?.running === true,
    start: (kind, work) => startJob(kind, null, work),
  });
  const listedStocks = (): ReturnType<typeof stocksOnLists> => {
    const account = mt5InUse(config) ? (mt5.view(contextScan()) as { view?: AccountView } | null) : null;
    const inMt5 = mt5InUse(config) ? (account?.view?.positions ?? []).flatMap((p) => p.ticker ?? []) : null;
    return stocksOnLists(config, { momentum: current(latestScan("momentum")), dip: current(latestScan("dip")) }, inMt5);
  };
  const search = new SearchService({ config: () => config.search, stocks: listedStocks, coins: coinsOnList });
  const reload = (): void => {
    config = loadConfig();
    clients = createClients(config);
    loadedAt = settingsChangedAt();
    mt5.configure(config);
  };
  const logins = createAiLogins();
  const release = (): void => {
    clearInterval(heartbeat);
    logins.close();
    mt5.stop();
    crypto.stop();
    releaseLock(lock);
  };
  const shutdown = (): void => {
    release();
    process.exit(0);
  };
  for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, shutdown);
  // Picks up config.json edited or deleted by hand while the server runs. Keys
  // edited by hand in .env still need a restart; keys saved from the dashboard
  // apply at once.
  const refreshIfChanged = (): void => {
    if (settingsChangedAt() !== loadedAt) reload();
  };
  const dashboard = join(PROJECT_ROOT, "dashboard", "index.html");
  const scripts = new Set(["/crypto.js", "/held.js", "/search.js"]);

  const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? "/", `http://${HOST}`);
    try {
      refreshIfChanged();
      if (req.method === "GET" && url.pathname === "/") {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
        res.end(readFileSync(dashboard));
        return;
      }
      if (req.method === "GET" && scripts.has(url.pathname)) {
        res.writeHead(200, { "content-type": "text/javascript; charset=utf-8", "cache-control": "no-store" });
        res.end(readFileSync(join(PROJECT_ROOT, "dashboard", url.pathname.slice(1))));
        return;
      }
      if (url.pathname === "/api/crypto" || url.pathname.startsWith("/api/crypto/")) {
        const action = url.pathname.slice("/api/crypto".length + 1);
        if (req.method === "POST" && req.headers[ACTION_HEADER] !== "1") {
          send(res, 403, { error: `missing ${ACTION_HEADER} header` });
          return;
        }
        const answer =
          req.method === "GET"
            ? await crypto.read(action, url.searchParams)
            : req.method === "POST"
              ? await crypto.act(action, (await readBody(req)) as Record<string, unknown>)
              : { status: 404, body: { error: "not found" } };
        send(res, answer.status, answer.body);
        return;
      }
      if (req.method === "GET" && url.pathname === "/api/state") {
        send(res, 200, state(config, clients, mt5));
        return;
      }
      if (req.method === "GET" && url.pathname === "/api/trends") {
        send(res, 200, trendsState(config));
        return;
      }
      if (req.method === "GET" && (url.pathname === "/api/search" || url.pathname.startsWith("/api/search/"))) {
        const answer = await search.read(url.pathname.slice("/api/search/".length), url.searchParams);
        send(res, answer.status, answer.body);
        return;
      }
      if (req.method === "GET" && url.pathname === "/api/gold") {
        send(res, 200, goldState(config));
        return;
      }
      if (req.method === "GET" && url.pathname === "/api/held") {
        send(res, 200, heldState(config, listedStocks()));
        return;
      }
      if (req.method === "GET" && url.pathname === "/api/mt5") {
        send(res, 200, { mt5: mt5.view(contextScan()) });
        return;
      }
      if (req.method === "GET" && url.pathname === "/api/settings") {
        send(res, 200, settingsPayload(config));
        return;
      }
      if (req.method === "GET" && url.pathname === "/api/reviews") {
        const symbol = (url.searchParams.get("symbol") ?? "").trim().toUpperCase();
        if (!/^[A-Z0-9.\-]{1,12}$/.test(symbol)) {
          send(res, 400, { error: "symbol is required" });
          return;
        }
        const reviews = loadReviews()
          .filter((s) => s.symbol.toUpperCase() === symbol)
          .sort((a, b) => b.review.analyzedAt - a.review.analyzedAt);
        send(res, 200, { reviews });
        return;
      }
      const login = req.method === "POST" ? /^\/api\/login\/(status|start|cancel)$/.exec(url.pathname)?.[1] : undefined;
      if (login !== undefined) {
        if (req.headers[ACTION_HEADER] !== "1") {
          send(res, 403, { error: `missing ${ACTION_HEADER} header` });
          return;
        }
        const { name } = (await readBody(req)) as { name?: unknown };
        if (!isAiName(name)) {
          send(res, 400, { error: "name must be claude or codex" });
          return;
        }
        send(res, 200, await logins[login as "status" | "start" | "cancel"](name));
        return;
      }
      if (req.method === "POST" && (url.pathname === "/api/settings" || url.pathname === "/api/settings/test")) {
        if (req.headers[ACTION_HEADER] !== "1") {
          send(res, 403, { error: `missing ${ACTION_HEADER} header` });
          return;
        }
        try {
          const body = (await readBody(req)) as { values?: unknown; keys?: unknown; name?: unknown };
          if (url.pathname === "/api/settings/test") {
            const name = typeof body.name === "string" ? body.name : "";
            if (!isApiKeyName(name)) throw new Error("unknown key name");
            send(res, 200, { message: await testApiKey(name) });
            return;
          }
          const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
          if (body.values !== undefined) {
            if (!isObject(body.values)) throw new Error("values must be an object");
            saveSettingValues(body.values);
          }
          if (body.keys !== undefined) {
            if (!isObject(body.keys)) throw new Error("keys must be an object");
            const keys: Record<string, string | null> = {};
            for (const [name, value] of Object.entries(body.keys)) {
              if (value !== null && typeof value !== "string") throw new Error(`${name} must be text or null`);
              keys[name] = value === null || value.trim() === "" ? null : value;
            }
            saveApiKeys(keys);
          }
          reload();
          send(res, 200, settingsPayload(config));
        } catch (error) {
          send(res, 400, { error: error instanceof Error ? error.message : String(error) });
        }
        return;
      }
      if (req.method === "POST" && url.pathname.startsWith("/api/portfolio/")) {
        if (req.headers[ACTION_HEADER] !== "1") {
          send(res, 403, { error: `missing ${ACTION_HEADER} header` });
          return;
        }
        let account: Strategy;
        try {
          const body = (await readBody(req)) as Record<string, unknown>;
          account = strategyField(body);
          if (url.pathname === "/api/portfolio/buy") {
            const optional = (name: string): number | undefined => (body[name] === undefined ? undefined : numberField(body, name));
            const stop = optional("stop");
            const target = optional("target");
            recordPurchase(
              config,
              {
                symbol: stringField(body, "symbol"),
                shares: numberField(body, "shares"),
                entryPrice: numberField(body, "entryPrice"),
                ...(stop === undefined ? {} : { stop }),
                ...(target === undefined ? {} : { target }),
              },
              account,
            );
          } else if (url.pathname === "/api/portfolio/sell") {
            recordSale(config, stringField(body, "id"), numberField(body, "exitPrice"), account);
          } else if (url.pathname === "/api/portfolio/remove") {
            removePurchase(config, stringField(body, "id"), account);
          } else {
            send(res, 404, { error: "not found" });
            return;
          }
        } catch (error) {
          // Validation failures from the portfolio rules are the caller's to fix.
          send(res, 400, { error: error instanceof Error ? error.message : String(error) });
          return;
        }
        send(res, 200, { portfolio: portfolioReport(loadPortfolio(config, account)) });
        return;
      }
      if (req.method === "POST" && url.pathname === "/api/gold/scan") {
        if (req.headers[ACTION_HEADER] !== "1") {
          send(res, 403, { error: `missing ${ACTION_HEADER} header` });
          return;
        }
        if (job?.running) {
          send(res, 409, { error: "Something is already running; wait for it to finish" });
          return;
        }
        const scanConfig = config;
        send(res, 202, { job: startJob("gold", null, (log) => withProvider((provider) => runGoldScan(scanConfig, provider, log))) });
        return;
      }
      if (req.method === "POST" && url.pathname.startsWith("/api/trends/")) {
        if (req.headers[ACTION_HEADER] !== "1") {
          send(res, 403, { error: `missing ${ACTION_HEADER} header` });
          return;
        }
        await trendsAction(url.pathname.slice("/api/trends/".length), (await readBody(req)) as Record<string, unknown>, config, clients, logins, res);
        return;
      }
      if (req.method === "POST" && url.pathname === "/api/shutdown") {
        // For the stop scripts: a clean exit closes the MT5 link and frees the lock for other computers.
        if (req.headers[ACTION_HEADER] !== "1") {
          send(res, 403, { error: `missing ${ACTION_HEADER} header` });
          return;
        }
        send(res, 200, { stopping: true });
        setTimeout(shutdown, 100);
        return;
      }
      if (req.method === "POST" && url.pathname === "/api/job/stop") {
        if (req.headers[ACTION_HEADER] !== "1") {
          send(res, 403, { error: `missing ${ACTION_HEADER} header` });
          return;
        }
        if (!job?.running || job.kind !== "deep-batch") {
          send(res, 409, { error: "no batch of news checks is running" });
          return;
        }
        job.stopRequested = true;
        job.log.push("Stopping: no new reviews will start; the ones in progress will finish");
        send(res, 200, { job });
        return;
      }
      if (req.method === "POST" && ["/api/scan", "/api/journal", "/api/deep", "/api/deep/batch"].includes(url.pathname)) {
        if (req.headers[ACTION_HEADER] !== "1") {
          send(res, 403, { error: `missing ${ACTION_HEADER} header` });
          return;
        }
        if (job?.running) {
          send(res, 409, { error: `a ${job.kind} job is already running` });
          return;
        }
        if (url.pathname === "/api/deep") {
          const body = (await readBody(req)) as Record<string, unknown>;
          const symbol = typeof body.symbol === "string" ? body.symbol.trim().toUpperCase() : "";
          if (!/^[A-Z0-9.\-]{1,12}$/.test(symbol)) {
            send(res, 400, { error: "symbol is required" });
            return;
          }
          const list = strategyField(body);
          const jev = clients.jev;
          const ais = await readyAis(clients, logins);
          startAiJob(res, ais, () =>
            startJob(
              "deep",
              symbol,
              (log, self) =>
                withProvider(async (provider) => {
                  self.failed = (await runDeepReview(symbol, ais, provider, config, log, list, jev)).failed;
                }),
              [],
              list,
            ),
          );
          return;
        }
        if (url.pathname === "/api/deep/batch") {
          const body = (await readBody(req)) as Record<string, unknown>;
          const top = typeof body.top === "number" ? body.top : NaN;
          if (!Number.isInteger(top) || top < 1 || top > 500) {
            send(res, 400, { error: "top must be a whole number from 1 to 500" });
            return;
          }
          const list = strategyField(body);
          const scan = readJson<ScanResult | null>(strategyPaths(list).latestScan, null);
          if (scan === null || scan.version !== SCAN_VERSION) {
            send(res, 400, { error: "Run a scan first" });
            return;
          }
          const ais = await readyAis(clients, logins);
          const picks = new Map(pickForReview(scan, top, ais.map((a) => a.name)).map((p) => [p.symbol, p.ais]));
          if (ais.length > 0 && picks.size === 0) {
            send(res, 400, { error: `The top ${top} already have a news check from this scan` });
            return;
          }
          const jev = clients.jev;
          startAiJob(res, ais, () =>
            startJob(
              "deep-batch",
              null,
              (log, self) =>
                withProvider(async (provider) => {
                  log(`${aiList(ais.map((a) => a.name))} will check ${picks.size} stock(s), ${REVIEW_CONCURRENCY} at a time`);
                  const check = (s: string) => runDeepReview(s, ais.filter((a) => picks.get(s)?.includes(a.name)), provider, config, log, list, jev);
                  const result = await reviewInBatches([...picks.keys()], check, {
                    concurrency: REVIEW_CONCURRENCY,
                    shouldStop: () => self.stopRequested,
                    onProgress: (progress) => {
                      self.progress = progress;
                    },
                  });
                  for (const f of result.failed) log(`${f.symbol} could not be checked: ${f.message}`);
                  const reviewed = result.done - result.failed.length;
                  log(`Checked ${reviewed} of ${result.total}${result.stopped ? " (stopped early)" : ""}`);
                }),
              [...picks.keys()],
              list,
            ),
          );
          return;
        }
        const strategy = url.pathname === "/api/scan" ? strategyField((await readBody(req)) as Record<string, unknown>) : "momentum";
        const started =
          url.pathname === "/api/scan"
            ? startJob(
                "scan",
                null,
                async (log) => {
                  const provider = new TradingViewProvider();
                  try {
                    await runDailyScan(config, clients, provider, log, mt5.live(), strategy);
                    log("Scan finished");
                  } finally {
                    await provider.close();
                  }
                },
                [],
                strategy,
              )
            : startJob("journal", null, async (log) => {
                const provider = new TradingViewProvider();
                try {
                  log("Updating prices of your positions");
                  // Both accounts and both paper records move forward together.
                  for (const list of ["momentum", "dip"] as const) {
                    await refreshPortfolioPrices(config, provider, list);
                    const { journal, errors } = await refreshJournal(loadJournal(config, list), provider, config, log);
                    writeJsonAtomic(strategyPaths(list).journal, journal);
                    for (const e of errors) log(`Could not update ${e}`);
                  }
                  await refreshFollowUp(provider, config, log);
                  log("Prices updated");
                } finally {
                  await provider.close();
                }
              });
        send(res, 202, { job: started });
        return;
      }
      send(res, 404, { error: "not found" });
    } catch (error) {
      send(res, 500, { error: error instanceof Error ? error.message : String(error) });
    }
  });

  // Without this, a taken port crashes the server and its lock blocks other computers for ten minutes.
  server.on("error", (error: NodeJS.ErrnoException) => {
    release();
    const other = port < 65_535 ? port + 1 : port - 1;
    console.error(
      error.code === "EADDRINUSE" || error.code === "EACCES"
        ? `Port ${port} cannot be used: another program has it, or this computer reserves it. Add the line PORT=${other} to the .env file in the project folder, then start the dashboard again.`
        : error.message,
    );
    process.exit(1);
  });
  server.listen(port, HOST, () => {
    console.log(`Dashboard: http://${HOST}:${port}`);
    crypto.watch();
    for (const note of clients.notes) console.log(`note: ${note}`);
  });
}

try {
  await main();
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}
