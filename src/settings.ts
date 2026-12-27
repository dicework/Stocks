/**
 * Runtime settings: secrets in .env, overrides in config.json.
 *
 * config.json holds only the values that differ from config.ts defaults. Both
 * files can be edited by hand or from the dashboard; either way the merged
 * result is validated before it is used or saved.
 */

import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { type AppConfig, DEFAULT_CONFIG, validateConfig } from "./config.ts";
import { JevClient } from "./data/jev.ts";
import { MT5_SUPPORTED } from "./data/mt5.ts";
import { askClaude, checkSignIn, findClaude } from "./data/claude-code.ts";
import { DeepAnalyst } from "./engine/deep-analysis.ts";
import { TrendAnalyst } from "./engine/trend-review.ts";
import { deepMerge, mergeOverrides } from "./settings/editable.ts";
import { applyEnvUpdates, maskSecret, validateSecret } from "./settings/env-file.ts";
import { withFileRetry, writeJsonAtomic } from "./store/files.ts";

export const PROJECT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const ENV_FILE = join(PROJECT_ROOT, ".env");
const CONFIG_FILE = join(PROJECT_ROOT, "config.json");

export function loadEnv(): void {
  if (existsSync(ENV_FILE)) process.loadEnvFile(ENV_FILE);
}

function readOverrides(): Record<string, unknown> {
  if (!existsSync(CONFIG_FILE)) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(CONFIG_FILE, "utf8"));
  } catch (error) {
    throw new Error(`config.json is not valid JSON: ${String(error)}`);
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) throw new Error("config.json must hold an object");
  return parsed as Record<string, unknown>;
}

function withOverrides(overrides: Record<string, unknown>): AppConfig {
  const config = deepMerge(DEFAULT_CONFIG, overrides);
  validateConfig(config);
  return config;
}

export function loadConfig(): AppConfig {
  return withOverrides(readOverrides());
}

/** Validates and saves dashboard edits; returns the new effective config. */
export function saveSettingValues(values: Readonly<Record<string, unknown>>): AppConfig {
  const overrides = mergeOverrides(readOverrides(), loadConfig(), values);
  const config = withOverrides(overrides);
  writeJsonAtomic(CONFIG_FILE, overrides);
  return config;
}

// ---------------------------------------------------------------- API keys

export const API_KEYS = [
  { name: "TYPESAFE_API_KEY", label: "Jev (TypeSafe) API key", help: "Turns on the Jev second opinion for every scan. From typesafe.ai." },
] as const;

export type ApiKeyName = (typeof API_KEYS)[number]["name"];

export function isApiKeyName(name: string): name is ApiKeyName {
  return API_KEYS.some((k) => k.name === name);
}

export function apiKeyStatus(): Array<{ name: ApiKeyName; label: string; help: string; set: boolean; masked: string | null }> {
  return API_KEYS.map((k) => {
    const value = process.env[k.name]?.trim() ?? "";
    return { name: k.name, label: k.label, help: k.help, set: value !== "", masked: value === "" ? null : maskSecret(value) };
  });
}

/**
 * Writes keys to .env and to this process's environment, so they take effect
 * without a restart. A null value removes the key.
 */
export function saveApiKeys(updates: Readonly<Record<string, string | null>>): void {
  const clean: Record<string, string | null> = {};
  for (const [name, value] of Object.entries(updates)) {
    if (!isApiKeyName(name)) throw new Error(`${name} is not a setting that can be saved here`);
    clean[name] = value === null ? null : validateSecret(name, value);
  }
  const text = existsSync(ENV_FILE) ? readFileSync(ENV_FILE, "utf8") : "";
  const tmp = `${ENV_FILE}.${process.pid}.tmp`;
  writeFileSync(tmp, applyEnvUpdates(text, clean), "utf8");
  withFileRetry(() => renameSync(tmp, ENV_FILE));
  for (const [name, value] of Object.entries(clean)) {
    if (value === null) delete process.env[name];
    else process.env[name] = value;
  }
}

/** Checks the saved key against its service. Resolves with a message, rejects with the reason. */
export async function testApiKey(name: ApiKeyName): Promise<string> {
  const key = process.env[name]?.trim();
  if (!key) throw new Error("No key saved yet");
  const response = await new JevClient({ apiKey: key, maxRetries: 1 }).systemOne(
    { note: "connection check" },
    { ok: { type: "noul", instructions: "Is `note` a connection check?", criteria: { true: "Yes", false: "No" } } },
  );
  return `Jev answered (model ${response.model})`;
}

/** Whether Claude Code is on this computer; the sign-in itself is checked by the Test button, which takes a moment. */
export function claudeInstalled(): boolean {
  return findClaude() !== null;
}

/** Checks that Claude Code is signed in with a Claude plan. Uses none of the plan. */
export function testClaude(): Promise<string> {
  return checkSignIn();
}

// ---------------------------------------------------------------- clients

export interface Clients {
  jev: JevClient | null;
  analyst: DeepAnalyst | null;
  /** Claude on the Trends tab: company reviews and the weekly summary. */
  trendAnalyst: TrendAnalyst | null;
  /** Why a layer is off, for the console and the dashboard. */
  notes: string[];
}

export function createClients(config: AppConfig): Clients {
  const notes: string[] = [];

  const jevKey = process.env.TYPESAFE_API_KEY?.trim();
  const jev = jevKey ? new JevClient({ apiKey: jevKey }) : null;
  if (jev === null) notes.push("Jev is off: add a Jev key in Settings.");
  if (config.mt5.enabled && !MT5_SUPPORTED) {
    notes.push("MetaTrader 5 is switched on in Settings, but it only works on Windows, so this computer sizes trades from Settings.");
  }

  let analyst: DeepAnalyst | null = null;
  let trendAnalyst: TrendAnalyst | null = null;
  if (!config.deepAnalysis.enabled || process.env.DEEP_ANALYSIS === "off") {
    notes.push("Claude is switched off in Settings.");
  } else if (!claudeInstalled()) {
    notes.push("Claude is off: install Claude Code and sign in with your Claude plan (see Settings).");
  } else {
    analyst = new DeepAnalyst({
      effort: config.deepAnalysis.effort,
      maxWebSearches: config.deepAnalysis.maxWebSearches,
      standoutMinConviction: config.deepAnalysis.standoutMinConviction,
    });
    trendAnalyst = new TrendAnalyst({ ask: askClaude, effort: config.trends.effort, maxWebSearches: config.trends.maxWebSearches, connectionSearches: config.trends.connections.maxWebSearches });
  }

  return { jev, analyst, trendAnalyst, notes };
}
