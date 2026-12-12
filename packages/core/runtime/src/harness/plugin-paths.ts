import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { fileURLToPath } from "node:url";
import type { RuntimeInstallation } from "./agent-host-port.js";

export type { RuntimeInstallation };

/** `dist/` of the runtime package. Both `src/harness/` and `dist/harness/` sit two levels below the package root. */
const DIST = new URL("../../dist/", import.meta.url);

/** Copies of the built-in plugins' sources (T1.12, `scripts/generate-plugin-sources.mjs`). */
export function pluginSourcesRoot(): string { return fileURLToPath(new URL("plugin-sources/", DIST)); }
/** Copies of the sources of packages built-in plugins use (`package-sources/`). */
export function packageSourcesRoot(): string { return fileURLToPath(new URL("package-sources/", DIST)); }
/** Declarations custom plugins are type-checked against (T1.13, `scripts/generate-plugin-types.mjs`). */
export function pluginTypesRoot(): string { return fileURLToPath(new URL("plugin-types/", DIST)); }

let version: string | undefined;
function runtimeVersion(): string {
  // perf-allow: read once per process; the Host asks for the installation at boot.
  return version ??= (JSON.parse(readFileSync(new URL("../package.json", DIST), "utf8")) as { version: string }).version;
}

function resolveModule(specifier: string, from: string): string {
  try { return fileURLToPath(import.meta.resolve(specifier)); } catch (error) {
    if (from === "@actspace/runtime") throw error;
  }

  // Copies are ESM. createRequire would select the require branch of conditional exports.
  // Node needs a flag for import.meta.resolve's parent argument, so scope the parent
  // override to this single synchronous lookup of a plugin-local dependency.
  const parentURL = import.meta.resolve(`${from}/manifest`);
  const hook = registerHooks({
    resolve(id, context, next) {
      return next(id, id === specifier ? { ...context, parentURL } : context);
    },
  });
  try { return fileURLToPath(import.meta.resolve(specifier)); }
  finally { hook.deregister(); }
}

/**
 * This app's installation (`RuntimeInstallation`). Host code only: it finds the runtime package from this file's own
 * location, which a copied plugin would not share; the Host hands the result to the Harness.
 */
export function runtimeInstallation(): RuntimeInstallation {
  return Object.freeze({ version: runtimeVersion(), defaultHarnessRoot: fileURLToPath(new URL("default-harness", DIST)), pluginSourcesRoot: pluginSourcesRoot(), pluginTypesRoot: pluginTypesRoot(), resolveModule });
}
