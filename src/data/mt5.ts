/**
 * MetaTrader 5, read-only, through scripts/mt5_bridge.py.
 *
 * The bridge uses MetaQuotes' official Python package against the terminal the
 * owner has running and logged in. It has no trading functions: nothing here can
 * open, change or close a position, and no password passes through it.
 *
 * Nothing is specific to one broker or account. Currency, symbol names, volume
 * steps and financing all come from whichever account is logged in, so switching
 * account or broker needs no change here.
 */

import { spawn } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export interface Mt5Position {
  ticket: number;
  symbol: string;
  isin: string | null;
  description: string | null;
  path: string | null;
  side: "buy" | "sell";
  volume: number;
  priceOpen: number;
  priceCurrent: number;
  sl: number | null;
  tp: number | null;
  /** Financing charged so far, account currency. */
  swap: number;
  /** Open profit, account currency. */
  profit: number;
  /** Open time, epoch milliseconds. */
  openTime: number;
  magic: number;
  comment: string;
  /** Loss if the stop is hit from the current price, account currency; null without a stop. */
  riskToStop: number | null;
  /** Loss if the stop is hit, measured from the entry price: the risk the trade was opened with. */
  riskAtEntry: number | null;
  /** Position value at the current price, account currency. */
  value: number | null;
}

export interface Mt5Order {
  ticket: number;
  symbol: string;
  type: string;
  volume: number;
  priceOpen: number;
  sl: number | null;
  tp: number | null;
  setupTime: number;
}

export interface Mt5Account {
  login: number;
  server: string;
  company: string;
  mode: "demo" | "contest" | "real" | "unknown";
  currency: string;
  balance: number;
  equity: number;
  margin: number;
  freeMargin: number;
  marginLevel: number | null;
  leverage: number;
  /** False when logged in with the read-only investor password. */
  tradeAllowed: boolean;
}

export interface Mt5Snapshot {
  time: number;
  terminal: { connected: boolean; algoTrading: boolean };
  account: Mt5Account;
  /** US dollars per unit of the account currency; null when the broker quotes no rate. */
  usdPerUnit: number | null;
  fxSymbol: string | null;
  positions: Mt5Position[];
  orders: Mt5Order[];
}

export type Mt5Reading = { ok: true; snapshot: Mt5Snapshot } | { ok: false; time: number; error: string };

export interface BrokerSymbol {
  name: string;
  isin: string | null;
  description: string;
  path: string;
  currency: string;
  contractSize: number;
  volumeMin: number;
  volumeStep: number;
  /** Yearly financing on a long position in percent; null when the broker charges it another way. */
  financingPctPerYear: number | null;
  /** Margin the broker requires on a long position, in percent of its value (5 means up to 20x); null when unknown. */
  marginPct: number | null;
}

export interface BrokerSymbols {
  time: number;
  server: string;
  company: string;
  symbols: BrokerSymbol[];
}

// --------------------------------------------------------------------------
// Parsing. The bridge is another process, so its output is checked field by
// field; anything malformed is an error, never a partly-filled snapshot.
// --------------------------------------------------------------------------

type Json = Record<string, unknown>;

const isObject = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);

function num(o: Json, key: string): number {
  const v = o[key];
  if (typeof v !== "number" || !Number.isFinite(v)) throw new Error(`MT5 bridge: ${key} is not a number`);
  return v;
}

function optNum(o: Json, key: string): number | null {
  return o[key] === null || o[key] === undefined ? null : num(o, key);
}

function str(o: Json, key: string): string {
  const v = o[key];
  if (typeof v !== "string") throw new Error(`MT5 bridge: ${key} is not text`);
  return v;
}

function optStr(o: Json, key: string): string | null {
  return o[key] === null || o[key] === undefined ? null : str(o, key);
}

function bool(o: Json, key: string): boolean {
  const v = o[key];
  if (typeof v !== "boolean") throw new Error(`MT5 bridge: ${key} is not true or false`);
  return v;
}

function list(o: Json, key: string): Json[] {
  const v = o[key];
  if (!Array.isArray(v) || !v.every(isObject)) throw new Error(`MT5 bridge: ${key} is not a list`);
  return v;
}

function object(o: Json, key: string): Json {
  const v = o[key];
  if (!isObject(v)) throw new Error(`MT5 bridge: ${key} is missing`);
  return v;
}

function position(p: Json): Mt5Position {
  const side = str(p, "side");
  if (side !== "buy" && side !== "sell") throw new Error(`MT5 bridge: unknown side ${side}`);
  return {
    ticket: num(p, "ticket"),
    symbol: str(p, "symbol"),
    isin: optStr(p, "isin"),
    description: optStr(p, "description"),
    path: optStr(p, "path"),
    side,
    volume: num(p, "volume"),
    priceOpen: num(p, "priceOpen"),
    priceCurrent: num(p, "priceCurrent"),
    sl: optNum(p, "sl"),
    tp: optNum(p, "tp"),
    swap: num(p, "swap"),
    profit: num(p, "profit"),
    openTime: num(p, "openTime"),
    magic: num(p, "magic"),
    comment: str(p, "comment"),
    riskToStop: optNum(p, "riskToStop"),
    riskAtEntry: optNum(p, "riskAtEntry"),
    value: optNum(p, "value"),
  };
}

function order(o: Json): Mt5Order {
  return {
    ticket: num(o, "ticket"),
    symbol: str(o, "symbol"),
    type: str(o, "type"),
    volume: num(o, "volume"),
    priceOpen: num(o, "priceOpen"),
    sl: optNum(o, "sl"),
    tp: optNum(o, "tp"),
    setupTime: num(o, "setupTime"),
  };
}

const MODES = new Set(["demo", "contest", "real", "unknown"]);

export function parseReading(raw: unknown): Mt5Reading {
  if (!isObject(raw)) return { ok: false, time: Date.now(), error: "MT5 bridge: output is not an object" };
  const time = typeof raw.time === "number" ? raw.time : Date.now();
  if (raw.ok !== true) return { ok: false, time, error: typeof raw.error === "string" ? raw.error : "MT5 bridge: unknown error" };
  try {
    const t = object(raw, "terminal");
    const a = object(raw, "account");
    const mode = str(a, "mode");
    if (!MODES.has(mode)) throw new Error(`MT5 bridge: unknown account mode ${mode}`);
    return {
      ok: true,
      snapshot: {
        time: num(raw, "time"),
        terminal: { connected: bool(t, "connected"), algoTrading: bool(t, "algoTrading") },
        account: {
          login: num(a, "login"),
          server: str(a, "server"),
          company: str(a, "company"),
          mode: mode as Mt5Account["mode"],
          currency: str(a, "currency"),
          balance: num(a, "balance"),
          equity: num(a, "equity"),
          margin: num(a, "margin"),
          freeMargin: num(a, "freeMargin"),
          marginLevel: optNum(a, "marginLevel"),
          leverage: num(a, "leverage"),
          tradeAllowed: bool(a, "tradeAllowed"),
        },
        usdPerUnit: optNum(raw, "usdPerUnit"),
        fxSymbol: optStr(raw, "fxSymbol"),
        positions: list(raw, "positions").map(position),
        orders: list(raw, "orders").map(order),
      },
    };
  } catch (error) {
    return { ok: false, time, error: error instanceof Error ? error.message : String(error) };
  }
}

/** The bridge's `--symbols` output. */
export function parseSymbols(raw: unknown): BrokerSymbols {
  if (!isObject(raw)) throw new Error("MT5 bridge: symbol list is not an object");
  if (raw.ok !== true) throw new Error(typeof raw.error === "string" ? raw.error : "MT5 bridge: symbol list failed");
  return symbolList(raw);
}

/** A symbol list as saved to disk, checked field by field like the bridge's own output. */
export function symbolList(raw: unknown): BrokerSymbols {
  if (!isObject(raw)) throw new Error("MT5 bridge: symbol list is not an object");
  return {
    time: num(raw, "time"),
    server: str(raw, "server"),
    company: str(raw, "company"),
    symbols: list(raw, "symbols").map((s) => ({
      name: str(s, "name"),
      isin: optStr(s, "isin"),
      description: str(s, "description"),
      path: str(s, "path"),
      currency: str(s, "currency"),
      contractSize: num(s, "contractSize"),
      volumeMin: num(s, "volumeMin"),
      volumeStep: num(s, "volumeStep"),
      financingPctPerYear: optNum(s, "financingPctPerYear"),
      marginPct: optNum(s, "marginPct"),
    })),
  };
}

// --------------------------------------------------------------------------
// Running the bridge.
// --------------------------------------------------------------------------

const BRIDGE = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "scripts", "mt5_bridge.py");

/**
 * MetaQuotes publishes its Python package for Windows only. The settings travel
 * with the project folder, so on any other computer MT5 counts as off whatever
 * they say, instead of stopping every scan there.
 */
export const MT5_SUPPORTED = process.platform === "win32";

/** Whether this computer uses the MT5 account: switched on in Settings and able to run the bridge. */
export function mt5InUse(config: { mt5: { enabled: boolean } }): boolean {
  return config.mt5.enabled && MT5_SUPPORTED;
}

/** The Python that has the MetaTrader5 package: ADVISOR_PYTHON, else the Windows launcher. */
function python(): string {
  return process.env.ADVISOR_PYTHON?.trim() || (process.platform === "win32" ? "py" : "python3");
}

/** Runs the bridge once (`--once` or `--symbols`) and returns its parsed JSON output. */
export function runBridge(mode: "once" | "symbols", timeoutMs = 60_000): Promise<unknown> {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(python(), [BRIDGE, `--${mode}`], { windowsHide: true });
    let out = "";
    let err = "";
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`MT5 bridge did not answer within ${timeoutMs / 1000}s`));
    }, timeoutMs);
    child.stdout.on("data", (d: Buffer) => (out += d.toString("utf8")));
    child.stderr.on("data", (d: Buffer) => (err += d.toString("utf8")));
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(new Error(`cannot start Python for the MT5 bridge (${error.message}); set ADVISOR_PYTHON`));
    });
    child.on("close", () => {
      clearTimeout(timer);
      try {
        resolvePromise(JSON.parse(out));
      } catch {
        reject(new Error(`MT5 bridge failed: ${(err || out).trim().split("\n").slice(-3).join(" ") || "no output"}`));
      }
    });
  });
}

/**
 * Keeps a `--watch` bridge running and hands every reading to `onReading`.
 * If the process dies it is restarted, waiting longer after each failure.
 */
export class Mt5Watcher {
  readonly #intervalSeconds: number;
  readonly #onReading: (reading: Mt5Reading) => void;
  #child: ReturnType<typeof spawn> | null = null;
  #stopped = false;
  #failures = 0;
  #restart: ReturnType<typeof setTimeout> | null = null;

  constructor(intervalSeconds: number, onReading: (reading: Mt5Reading) => void) {
    this.#intervalSeconds = intervalSeconds;
    this.#onReading = onReading;
  }

  start(): void {
    this.#stopped = false;
    const child = spawn(python(), ["-u", BRIDGE, "--watch", String(this.#intervalSeconds)], { windowsHide: true });
    this.#child = child;
    let buffer = "";
    let err = "";
    child.stdout?.on("data", (d: Buffer) => {
      buffer += d.toString("utf8");
      let newline = buffer.indexOf("\n");
      while (newline >= 0) {
        const line = buffer.slice(0, newline).trim();
        buffer = buffer.slice(newline + 1);
        newline = buffer.indexOf("\n");
        if (line === "") continue;
        let raw: unknown;
        try {
          raw = JSON.parse(line);
        } catch {
          this.#onReading({ ok: false, time: Date.now(), error: "MT5 bridge printed something that is not JSON" });
          continue;
        }
        const reading = parseReading(raw);
        if (reading.ok) this.#failures = 0;
        this.#onReading(reading);
      }
    });
    child.stderr?.on("data", (d: Buffer) => (err = (err + d.toString("utf8")).slice(-2000)));
    child.on("error", (error) => {
      this.#onReading({ ok: false, time: Date.now(), error: `cannot start Python for the MT5 bridge (${error.message}); set ADVISOR_PYTHON` });
    });
    child.on("close", () => {
      this.#child = null;
      if (this.#stopped) return;
      const lastLine = err.trim().split("\n").pop() ?? "";
      this.#onReading({ ok: false, time: Date.now(), error: `MT5 bridge stopped${lastLine ? `: ${lastLine}` : ""}` });
      this.#failures += 1;
      const wait = Math.min(60, 5 * 2 ** (this.#failures - 1)) * 1000;
      this.#restart = setTimeout(() => this.start(), wait);
    });
  }

  stop(): void {
    this.#stopped = true;
    if (this.#restart !== null) clearTimeout(this.#restart);
    this.#child?.kill();
    this.#child = null;
  }
}
