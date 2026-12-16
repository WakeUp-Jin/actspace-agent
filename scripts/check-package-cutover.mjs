import { readFile, readdir } from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));
const strict = process.argv.includes("--strict");
const sourceRoots = ["apps", "packages", "scripts"];
const findings = {
  monolith: [],
  deepImports: [],
  genericPlugins: [],
  retiredPaths: [],
};

const sourceExtensions = /\.(?:ts|tsx|js|jsx|mjs|cjs|json)$/;
const retired = ["kairos:", "plugins:fs-watch:", "/eval", "@actspace/agent-core"];

// These exact files describe custom bundle-local plugins/, not the retired workspace
// plugins/ tree. Keep this exception category-specific: legacy imports remain forbidden.
const bundlePluginFiles = new Set([
  "apps/desktop/src/renderer/mock/scenarios/plugin-edit.ts",
  "apps/desktop/src/renderer/test/plugin-edit-approval.test.tsx",
  "packages/harness-evolution/harness-control/src/test/startup-load.test.ts",
  "packages/harness-evolution/harness-repo/src/composition.ts",
  "packages/harness-evolution/harness-repo/src/contracts.ts",
  "packages/harness-evolution/harness-repo/src/copy-builtin.ts",
  "packages/harness-evolution/harness-repo/src/read.ts",
  "packages/harness-evolution/harness-repo/src/review.ts",
  "packages/harness-evolution/harness-repo/src/validate.ts",
  "packages/harness-evolution/harness-repo/src/test/composition.test.ts",
  "packages/harness-evolution/harness-repo/src/test/copy-builtin.test.ts",
  "packages/harness-evolution/harness-repo/src/test/edits.test.ts",
  "packages/harness-evolution/harness-repo/src/test/read.test.ts",
  "packages/harness-evolution/harness-repo/src/test/review.test.ts",
  "packages/harness-evolution/harness-repo/src/test/validate.test.ts",
  "packages/harness-evolution/plugin-manager/src/build.ts",
  "packages/harness-evolution/plugin-manager/src/test/build.test.ts",
  "packages/harness-evolution/plugin-manager/src/test/edits-fixture.ts",
  "packages/harness-evolution/plugin-manager/src/test/edits.test.ts",
  "packages/harness-evolution/plugin-manager/src/test/inspect.test.ts",
  "packages/harness-evolution/plugin-manager/src/test/lifecycle.test.ts",
  "packages/harness-evolution/plugin-manager/src/test/pipeline.test.ts",
  "packages/harness-evolution/plugin-manager/src/test/refresh.test.ts",
  "packages/harness-evolution/plugin-manager/src/test/passive.test.ts",
  "packages/core/runtime/src/harness/evaluation-candidate.test.ts",
  "apps/desktop/src/renderer/mock/harness-evolution-fixture.ts",
  "apps/desktop/src/renderer/test/context-change-model.test.ts",
  "packages/harness-evolution/harness-repo/src/context-review.ts",
  "packages/harness-evolution/harness-repo/src/test/context-review.test.ts",
  "packages/harness-evolution/plugin-manager/src/test/context-flow.test.ts",
  "apps/desktop/src/renderer/test/harness-evolution-page.test.tsx",
]);
// Generated skill reference pages live under references/plugins/, not workspace plugins/.
const pluginReferenceFiles = new Set([
  "scripts/generate-actspace-docs.mjs",
  "packages/skill/official-skills/src/test/resources.test.ts",
  // Per-Agent harness repo layout: `agents/<id>/plugins/...` is a path in the Agent's own Harness repository.
  "packages/harness-evolution/harness-repo/src/test/agent-layout.test.ts",
  "packages/harness-evolution/plugin-manager/src/test/agents.test.ts",
]);

async function walk(path) {
  let entries;
  try { entries = await readdir(path, { withFileTypes: true }); } catch (error) {
    if (error.code === "ENOENT") return;
    throw error;
  }
  for (const entry of entries) {
    if (entry.name === "node_modules" || entry.name.startsWith("dist") || entry.name === ".tmp" || entry.name === ".astro") continue;
    const target = join(path, entry.name);
    if (entry.isDirectory()) await walk(target);
    else if (sourceExtensions.test(entry.name)) await scanFile(target);
  }
}

function referencesWorkspacePlugins(source, path) {
  // Match the root segment, never a nested path like packages/<group>/<pkg>/src/plugins/.
  // Bare paths in manifests and imports are workspace references. Other bare strings
  // can be bundle-local paths, e.g. join(artifactRoot, "plugins/side-chat").
  const paths = source.replace(/\\+/g, "/");
  if (/(?:^|["'`\s}])\/plugins(?=\/|["'`]|$)/m.test(paths)) return true;
  if (path.endsWith(".json") && /"plugins\//.test(paths)) return true;
  if (/(?:\bfrom|\bimport|\bimport\s*\(|\brequire\s*\()\s*["'`]plugins\//.test(paths)) return true;
  // A relative import can reach the workspace root or stay inside its package.
  for (const [, prefix] of paths.matchAll(/["'`]((?:\.{1,2}\/)+)plugins(?=\/|["'`])/g)) {
    if (resolve(dirname(path), prefix) === repoRoot) return true;
  }
  return false;
}

async function scanFile(path) {
  const source = await readFile(path, "utf8");
  const label = relative(repoRoot, path).replaceAll("\\", "/");
  // Test fixtures intentionally contain retired package names to exercise the
  // documentation checker; they are not runtime reachability edges.
  if (label.startsWith("scripts/test/")) return;
  if (!label.endsWith("scripts/check-package-cutover.mjs") && !label.endsWith("scripts/check-v2-legacy-removal.mjs") && !label.endsWith("scripts/check-package-boundaries.mjs")) {
    if (source.includes("@actspace/agent-runtime")) findings.monolith.push(label);
    // A module specifier cannot span prose whitespace or backtick delimiters.
    if (/packages\/agent-runtime\/src\//.test(source) || /@actspace\/[^"'`\s]+\/src\//.test(source)) findings.deepImports.push(label);
    if (referencesWorkspacePlugins(source, path) && !source.includes("browser-bridge") && !bundlePluginFiles.has(label) && !pluginReferenceFiles.has(label)) findings.genericPlugins.push(label);
    // Tests may use retired names as plain fixture data (for example "/eval" as a sandbox path).
    const isTest = /(?:^|[\\/])test[\\/]/.test(label) || /\.test\.[cm]?[jt]sx?$/.test(label);
    // "/eval" is the retired top-level sandbox mount; a nested segment such as `harness/evolution/eval` is a different directory.
    if (!isTest) for (const token of retired) if (token === "/eval" ? /(?<![\w.-])\/eval(?=[\s/\x22\x27`]|$)/u.test(source) : source.includes(token)) findings.retiredPaths.push(`${label}: ${token}`);
  }
}

for (const root of sourceRoots) await walk(join(repoRoot, root));

const total = Object.values(findings).reduce((sum, values) => sum + values.length, 0);
for (const [category, values] of Object.entries(findings)) {
  process.stdout.write(`${category}: ${values.length}\n`);
  for (const value of values.slice(0, 40)) process.stdout.write(`  ${value}\n`);
  if (values.length > 40) process.stdout.write(`  ... ${values.length - 40} more\n`);
}

if (strict && total > 0) {
  process.stderr.write(`package cutover check failed (${total} finding(s)); old runtime reachability remains.\n`);
  process.exitCode = 1;
} else {
  process.stdout.write(`package cutover check completed (${total} finding(s); use --strict for the final gate)\n`);
}
