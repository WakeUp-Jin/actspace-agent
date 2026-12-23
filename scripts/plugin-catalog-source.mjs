// Reads the plugin catalog (`PLUGIN_CATALOG`, `PLUGIN_PACKAGES_OUTSIDE_DEFAULT`) from the runtime's TypeScript
// source, so a check can compare against it where nothing is installed and nothing is built: the required
// base checks run that way. Reading `dist` instead means skipping there, and reporting mismatches that are
// not in the checkout whenever the build is older than the source.
//
// Node evaluates the catalog module and everything it imports: the manifests, and what they import in turn.
// A manifest that takes one constant from the root of a package has every file that root reaches evaluated.
// Three rules stand in for the build:
//   - a relative import is the TypeScript file that package's own compiler takes. `./x.js` is `./x.ts`.
//     `./x`, which is how a package compiled to CommonJS writes it, is `./x.ts`, or else `./x/index.ts`;
//   - `@actspace/<package>` and `@actspace/<package>/<subpath>` go through that package's `exports`, and from
//     `dist/x.js` to `src/x.ts`;
//   - the root of `@actspace/cordis-adapter` is its `src/manifest.ts`. Manifests take `defineBuiltinPluginManifest`
//     from the package root, and the root's index also loads the Cordis runtime, an npm dependency.
// Everything else is refused, installed or not, so the result is the same on every machine. The error names
// the file and the import.
import { existsSync, readFileSync, readdirSync, realpathSync } from "node:fs";
import * as nodeModule from "node:module";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const CATALOG_SOURCE = "packages/core/runtime/src/plugin-catalog.ts";
const MANIFEST_HELPERS = { package: "@actspace/cordis-adapter", source: "src/manifest.ts" };

/** @returns {Map<string, string>} package name -> directory, for every `packages/<capability>/<package>`. */
function workspacePackages(repoRoot) {
  const packages = new Map();
  const base = join(repoRoot, "packages");
  for (const capability of readdirSync(base, { withFileTypes: true })) {
    if (!capability.isDirectory()) continue;
    for (const entry of readdirSync(join(base, capability.name), { withFileTypes: true })) {
      const directory = join(base, capability.name, entry.name);
      if (entry.isDirectory() && existsSync(join(directory, "package.json"))) packages.set(JSON.parse(readFileSync(join(directory, "package.json"), "utf8")).name, directory);
    }
  }
  return packages;
}

/** TypeScript to JavaScript with Node's own transform; the same step as `sourceJS` in check-desktop-runtime.mjs. */
function sourceJS(text) {
  // Node would turn a list of only inline type specifiers into a side-effect import; tsc drops the statement.
  const source = text.replace(/\b(?:import|export)\s*\{([^{}]*)\}\s*from\s*["'][^"'\n]+["']/g, (statement, names) => {
    const parts = names.split(",").map(name => name.trim()).filter(Boolean);
    return parts.length && parts.every(name => /^type\s+(?!as\b)/.test(name)) ? "" : statement;
  });
  // Node says once per process that `stripTypeScriptTypes` is experimental. This runs in `check:docs` on every
  // commit: the two lines would be in every run's output with nothing to act on. What the transform has to keep
  // doing is pinned by scripts/test/package-readmes.test.mjs. Every other warning goes through.
  const emitWarning = process.emitWarning;
  process.emitWarning = (warning, ...rest) => {
    if (rest[0] === "ExperimentalWarning" && String(warning).startsWith("stripTypeScriptTypes ")) return;
    emitWarning.call(process, warning, ...rest);
  };
  try {
    return nodeModule.stripTypeScriptTypes(source, { mode: "transform" });
  } finally {
    process.emitWarning = emitWarning;
  }
}

/**
 * @param {string} repoRoot
 * @returns {Promise<{ catalog: readonly object[], outsideDefault: readonly object[] }>}
 */
export async function loadPluginCatalogFromSource(repoRoot) {
  if (typeof nodeModule.registerHooks !== "function" || typeof nodeModule.stripTypeScriptTypes !== "function") {
    throw new Error(`reading TypeScript source needs Node 22.15 or newer; this is ${process.version}`);
  }
  // Modules are keyed by URL. Real paths keep the URLs this function hands out and the ones Node reports back the same.
  const root = realpathSync(repoRoot);
  const label = file => relative(root, file).split(sep).join("/");
  const inSource = file => file.startsWith(join(root, "packages") + sep) && file.endsWith(".ts");
  const packages = workspacePackages(root);
  const entry = pathToFileURL(join(root, CATALOG_SOURCE)).href;
  const found = file => ({ url: pathToFileURL(file).href, format: "module", shortCircuit: true });

  const hooks = nodeModule.registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier === entry) return found(fileURLToPath(entry));
      const parent = context.parentURL?.startsWith("file:") ? fileURLToPath(context.parentURL) : undefined;
      if (parent === undefined || !inSource(parent)) return nextResolve(specifier, context);
      if (nodeModule.isBuiltin(specifier)) return nextResolve(specifier, context);
      const refuse = why => new Error(`${label(parent)} imports "${specifier}", ${why}. The plugin catalog is read without node_modules and without a build: the catalog, the manifests and what they import in turn can import relative files, Node built-ins, and other workspace packages through an entry their package.json exports from dist (the source next to it is read instead).`);
      if (specifier.startsWith(".")) {
        const target = resolve(dirname(parent), specifier);
        const candidates = /\.[jt]s$/.test(specifier) ? [target.replace(/\.js$/, ".ts")] : [`${target}.ts`, join(target, "index.ts")];
        const file = candidates.find(candidate => inSource(candidate) && existsSync(candidate));
        if (file === undefined) throw refuse(candidates.length === 1 ? `but ${label(candidates[0])} does not exist` : `but neither ${label(candidates[0])} nor ${label(candidates[1])} exists`);
        return found(file);
      }
      const [, name, subpath] = /^(@[^/]+\/[^/]+)(?:\/(.+))?$/.exec(specifier) ?? [];
      const directory = packages.get(name);
      if (directory === undefined) throw refuse("which is not a workspace package");
      if (subpath === undefined && name === MANIFEST_HELPERS.package) return found(join(directory, MANIFEST_HELPERS.source));
      const exported = JSON.parse(readFileSync(join(directory, "package.json"), "utf8")).exports?.[subpath === undefined ? "." : `./${subpath}`];
      const built = typeof exported === "string" ? exported : exported?.import ?? exported?.default;
      if (typeof built !== "string") throw refuse(`which ${name} does not export`);
      const file = join(directory, built.replace(/^\.\/dist\//, "src/").replace(/\.js$/, ".ts"));
      if (!built.startsWith("./dist/") || !existsSync(file)) throw refuse(`but ${name} exports it from ${built}, and ${label(file)} does not exist`);
      return found(file);
    },
    load(url, context, nextLoad) {
      const file = url.startsWith("file:") ? fileURLToPath(url) : "";
      return inSource(file) ? { format: "module", source: sourceJS(readFileSync(file, "utf8")), shortCircuit: true } : nextLoad(url, context);
    },
  });
  try {
    const module = await import(entry);
    for (const name of ["PLUGIN_CATALOG", "PLUGIN_PACKAGES_OUTSIDE_DEFAULT"]) {
      if (!Array.isArray(module[name])) throw new Error(`${CATALOG_SOURCE} does not export ${name} as an array`);
    }
    return { catalog: module.PLUGIN_CATALOG, outsideDefault: module.PLUGIN_PACKAGES_OUTSIDE_DEFAULT };
  } catch (error) {
    // Node names the package and the missing export; the reader also needs the rule that made the root another file.
    if (error instanceof SyntaxError && error.message.includes(`'${MANIFEST_HELPERS.package}' does not provide an export named`)) {
      throw new Error(`${error.message}. Here the root of ${MANIFEST_HELPERS.package} is read from its ${MANIFEST_HELPERS.source}, so the catalog and the manifests can take from the root only what that file exports.`, { cause: error });
    }
    throw error;
  } finally {
    hooks.deregister();
  }
}
