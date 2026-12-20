import { PLUGIN_CATALOG, isHarnessToolPlugin } from "../dist/plugin-catalog.js";
import { artifactHash, scanModuleImports } from "@actspace/cordis-adapter";
import { build } from "esbuild";
import { DEFAULT_HARNESS_HOST_MODULES } from "../dist/harness/default-harness.js";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

// Explicit built-in closure, not an arbitrary npm plugin packager. Host contracts
// retain module identity; execution implementation code is bundled into artifacts.
// Entries are the Harness rows of the plugin catalog; each `module` is a package subpath.
//
// Two layers come out of one build:
// - the kernel (loop, context, tools runtime, sandbox, approval): one code-split closure at the
//   root of `dist/default-harness/`, published as the single artifact `actspace.default-harness`;
// - each tool plugin (`isHarnessToolPlugin`): a self-contained `plugins/<entry>/plugin.js`,
//   published under its own manifest so a Harness patch can replace that plugin alone.
// Tool plugins only reach the kernel through services, so bundling them separately duplicates
// nothing that relies on module identity; `pnpm check:plugin-identity` (scripts/check-plugin-identity.mjs) enforces that.
// A plugin names a kernel service by importing its definition (`TOOL_RUNTIME_SERVICE`, `LLM_SERVICE`, ...).
// That import must not carry the implementation along: the owning package keeps its definitions in a
// `service-keys.ts` that only type-imports the implementation and declares `"sideEffects": false`.
// `default-harness.test.ts` fails when a plugin artifact contains a service class.
const root = fileURLToPath(new URL("../", import.meta.url));
const outdir = join(root, "dist/default-harness");
const harness = PLUGIN_CATALOG.filter(entry => entry.loaders.includes("harness"));
const kernel = harness.filter(entry => !isHarnessToolPlugin(entry));
const plugins = harness.filter(isHarnessToolPlugin);
// esbuild's package-level external option also matches every subpath. Only
// share exact Host contracts. Data-only imports such as model-catalog-data
// must travel in the artifact unless the Host explicitly shares them.
const hostModules = new Set(DEFAULT_HARNESS_HOST_MODULES);
const contracts = {
  name: "host-contracts",
  setup(builder) {
    builder.onResolve({ filter: /^@actspace\// }, ({ path }) =>
      hostModules.has(path) ? { path, external: true } : undefined);
  },
};
const common = {
  absWorkingDir: root, bundle: true, format: "esm", platform: "node", target: "node22", plugins: [contracts], metafile: true, write: true,
  // Keep static CommonJS imports visible to esbuild; only its runtime Node requires need the shim.
  banner: { js: 'import { createRequire as __actspaceCreateRequire } from "node:module"; const require = __actspaceCreateRequire(import.meta.url);' },
};
const relativeOutputs = (result, prefix) => Object.keys(result.metafile.outputs).map(path => path.slice(prefix.length)).sort();
const entryPoints = (entry, out) => {
  const behavior = entry.manifest.behaviors[0];
  const validator = behavior?.contracts?.configValidator;
  return [
    { out, in: entry.module },
    ...(validator ? [{ out: `${out}-validate`, in: fileURLToPath(new URL(validator, import.meta.resolve(entry.module))) }] : []),
  ];
};

await rm(outdir, { recursive: true, force: true });
const kernelBuild = await build({ ...common, entryPoints: kernel.flatMap(entry => entryPoints(entry, entry.id)), outdir, splitting: true });
const inventory = { kernel: relativeOutputs(kernelBuild, "dist/default-harness/"), plugins: {}, moduleImports: {} };
// Publishing an artifact checks every import of every module. The Host does that on each start, so the imports are
// listed here once, by the file's hash, and a start neither parses these modules nor loads TypeScript.
const scanImports = async (directory, files) => {
  for (const file of files) {
    const bytes = await readFile(join(directory, file));
    inventory.moduleImports[artifactHash(bytes)] = await scanModuleImports(bytes.toString("utf8"));
  }
};
await scanImports(outdir, inventory.kernel);
// Same segment join as `publishPluginArtifact`'s sourceRoot in default-harness.ts; this is the
// artifact layout under dist, not the retired workspace plugins directory the cutover check hunts.
for (const entry of plugins) {
  const pluginDir = join("dist/default-harness", "plugins", entry.id);
  const result = await build({ ...common, entryPoints: entryPoints(entry, "plugin"), outdir: join(root, pluginDir), splitting: false });
  inventory.plugins[entry.id] = relativeOutputs(result, `${pluginDir}/`);
  await scanImports(join(root, pluginDir), inventory.plugins[entry.id]);
}
await mkdir(outdir, { recursive: true });
await writeFile(join(outdir, "files.json"), JSON.stringify(inventory, null, 2) + "\n");
const pluginFiles = Object.values(inventory.plugins).reduce((count, files) => count + files.length, 0);
console.log(`Default Harness: kernel ${inventory.kernel.length} fixed ESM files, ${plugins.length} tool plugins (${pluginFiles} files)`);
