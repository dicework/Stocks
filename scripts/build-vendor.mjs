/**
 * Rebuilds vendor/*.cjs: single-file bundles of the runtime dependencies, used
 * when node_modules cannot be installed (see src/data/vendor.ts).
 *
 * Run after changing a dependency version in package.json.
 */

import { spawnSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join } from "node:path";

import { projectRoot, requireToolchain } from "./toolchain.mjs";

const root = requireToolchain();
const esbuild = join(root, "node_modules", "esbuild", "bin", "esbuild");
const vendorDir = join(projectRoot, "vendor");
mkdirSync(vendorDir, { recursive: true });

const bundles = [
  // ws has optional native accelerators; it falls back to pure JS without them.
  { entry: "@mathieuc/tradingview/main.js", out: "tradingview.cjs", external: ["bufferutil", "utf-8-validate"] },
];

for (const { entry, out, external } of bundles) {
  const args = [
    join(root, "node_modules", entry),
    "--bundle",
    "--platform=node",
    "--format=cjs",
    "--target=node20",
    "--legal-comments=eof",
    `--outfile=${join(vendorDir, out)}`,
    ...external.map((e) => `--external:${e}`),
  ];
  const result = spawnSync(process.execPath, [esbuild, ...args], { stdio: "inherit" });
  if (result.status !== 0) process.exit(result.status ?? 1);
}
