/**
 * Loads a third-party package, falling back to a prebuilt bundle in vendor/.
 *
 * On a normal disk `npm install` puts the real package in node_modules and that
 * copy wins. On a synced cloud drive, where npm cannot write node_modules, the
 * single-file esbuild bundle in vendor/ is used instead. Rebuild the bundles with
 * `node scripts/build-vendor.mjs` after changing a dependency version.
 */

import { createRequire } from "node:module";

const require = createRequire(import.meta.url);

function isMissingModule(error: unknown, name: string): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { code?: string }).code === "MODULE_NOT_FOUND" &&
    String((error as { message?: string }).message).includes(name)
  );
}

export function loadDependency<T>(packageName: string, vendorFile: string): T {
  try {
    return require(packageName) as T;
  } catch (error) {
    if (!isMissingModule(error, packageName)) throw error;
    return require(`../../vendor/${vendorFile}`) as T;
  }
}
