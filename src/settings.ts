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
import { AI_NAMES, AI_TITLES, type AiName, type AskAi } from "./data/ai.ts";
import { AI_PROGRAMS } from "./data/ai-login.ts";
import { askClaude } from "./data/claude-code.ts";
import { askCodex } from "./data/codex.ts";
import { DeepAnalyst } from "./engine/deep-analysis.ts";
import { TrendAnalyst } from "./engine/trend-review.ts";
import type { AiClient } from "./pipeline/ask-ais.ts";
import { deepMerge, mergeOverrides, upgradeOverrides } from "./settings/editable.ts";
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
  return upgradeOverrides(parsed as Record<string, unknown>);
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

// ---------------------------------------------------------------- clients

export interface Clients {
  jev: JevClient | null;
  /** The AIs that are switched on and whose program is on this computer. Whether somebody is signed in is asked before each job. */
  ais: AiClient[];
  /** Why a layer is off, for the console and the dashboard. */
  notes: string[];
}

const ASK: Readonly<Record<AiName, AskAi>> = { claude: askClaude, codex: askCodex };

/** One AI with the settings of its panel. */
function aiClient(name: AiName, config: AppConfig): AiClient {
  const { model, effort, maxWebSearches, standoutMinConviction } = config.ai[name];
  const how = { ai: name, ask: ASK[name], model, effort, maxWebSearches };
  return {
    name,
    stocks: new DeepAnalyst({ ...how, standoutMinConviction }),
    trends: new TrendAnalyst({ ...how, connectionSearches: config.trends.connections.maxWebSearches }),
  };
}

export function createClients(config: AppConfig): Clients {
  const notes: string[] = [];

  const jevKey = process.env.TYPESAFE_API_KEY?.trim();
  const jev = jevKey ? new JevClient({ apiKey: jevKey }) : null;
  if (jev === null) notes.push("Jev is off: add a Jev key in Settings, under Advanced.");
  if (config.mt5.enabled && !MT5_SUPPORTED) {
    notes.push("MetaTrader 5 is switched on in Settings, but it only works on Windows, so this computer sizes trades from Settings.");
  }

  const ais: AiClient[] = [];
  for (const name of AI_NAMES) {
    if (!config.ai[name].enabled || process.env.DEEP_ANALYSIS === "off") {
      notes.push(`${AI_TITLES[name]} is switched off (see ${AI_TITLES[name]} at the top of the page).`);
    } else if (AI_PROGRAMS[name].find() === null) {
      notes.push(`${AI_TITLES[name]} is off: ${AI_PROGRAMS[name].notInstalled}`);
    } else {
      ais.push(aiClient(name, config));
    }
  }

  return { jev, ais, notes };
}
