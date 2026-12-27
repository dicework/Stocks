/**
 * Type-checks src/ with the strict project tsconfig.
 *
 * With a local node_modules this is plain `tsc --noEmit`. With an external
 * toolchain, a throwaway tsconfig in the toolchain directory extends the project
 * config and points type resolution at the toolchain's packages.
 */

import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

import { posix, projectRoot, requireToolchain } from "./toolchain.mjs";

const root = requireToolchain();
const tsc = join(root, "node_modules", "typescript", "bin", "tsc");

let project = join(projectRoot, "tsconfig.json");
if (root !== projectRoot) {
  const modules = posix(join(root, "node_modules"));
  project = join(root, "tsconfig.check.json");
  writeFileSync(
    project,
    JSON.stringify(
      {
        extends: posix(join(projectRoot, "tsconfig.json")),
        compilerOptions: {
          typeRoots: [`${modules}/@types`],
        },
        include: [`${posix(projectRoot)}/src/**/*.ts`],
      },
      null,
      2,
    ),
  );
}

const result = spawnSync(process.execPath, [tsc, "-p", project, "--pretty"], { stdio: "inherit" });
process.exit(result.status ?? 1);
