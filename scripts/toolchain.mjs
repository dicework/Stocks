/**
 * Locates dev tooling (TypeScript, type definitions, esbuild).
 *
 * A normal checkout uses the project's own node_modules. When the project lives
 * on a synced cloud drive that npm cannot write to, the tooling lives in a
 * directory on local disk instead: $ADVISOR_TOOLCHAIN, or a default under the
 * user's local app data.
 */

import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

export function toolchainRoot() {
  if (existsSync(join(projectRoot, "node_modules", "typescript"))) return projectRoot;
  const fromEnv = process.env.ADVISOR_TOOLCHAIN;
  if (fromEnv) return resolve(fromEnv);
  const base = process.env.LOCALAPPDATA ?? join(homedir(), ".cache");
  return join(base, "stocks-advisor-toolchain");
}

export function requireToolchain() {
  const root = toolchainRoot();
  if (!existsSync(join(root, "node_modules", "typescript"))) {
    console.error(
      `No TypeScript found. Either run "npm install" in ${projectRoot}, or create a toolchain:\n` +
        `  mkdir "${root}" && cd "${root}" && npm init -y && ` +
        `npm install typescript@5.7 @types/node@22 esbuild@0.24 @mathieuc/tradingview`,
    );
    process.exit(1);
  }
  return root;
}

/** Forward slashes keep generated JSON portable across Windows and POSIX. */
export const posix = (p) => p.replaceAll("\\", "/");
