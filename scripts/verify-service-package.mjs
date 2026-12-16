import { realpathSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, sep } from "node:path";

// Resolve from inside the deployment. A link back to the workspace would fail on another machine.
const root = realpathSync(process.argv[2]);
function file(path) {
  const actual = realpathSync(path);
  if (!actual.startsWith(root + sep) || !statSync(actual).isFile()) throw new Error("Missing or external service file: " + path);
  return actual;
}
const cli = createRequire(file(join(root, "dist/cli.js")));
const check = file(join(root, "plugin-check.sh"));
if (process.platform !== "win32" && !(statSync(check).mode & 0o111)) throw new Error("Plugin check launcher is not executable: " + check);
file(cli.resolve("@actspace/harness-repo"));
file(cli.resolve("@actspace/plugin-manager"));
file(cli.resolve("@actspace/agent-host"));
const runtimeEntry = file(cli.resolve("@actspace/runtime"));
const runtime = createRequire(runtimeEntry);
const stats = file(runtime.resolve("@actspace/stats-read-model"));
file(join(dirname(stats), "usage-read-model-worker.js"));
// The default Harness is prebuilt. Plugin edits are compiled by plugin-manager at runtime.
file(join(dirname(runtimeEntry), "default-harness", "files.json"));
const pluginManager = createRequire(file(runtime.resolve("@actspace/plugin-manager")));
file(pluginManager.resolve("typescript"));
