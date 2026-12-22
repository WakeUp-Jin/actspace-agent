import { readdir, readFile } from "node:fs/promises";
import { basename, delimiter, dirname, isAbsolute, join } from "node:path";

const nodeVersion = /^v\d+\.\d+\.\d+$/;

function nvmRoot(env: NodeJS.ProcessEnv) {
  const root = env.NVM_DIR || (env.HOME && join(env.HOME, ".nvm"));
  return root && isAbsolute(root) ? root : undefined;
}

/** Only inspect installed version directories, never source nvm.sh or an interactive shell. */
export async function nvmBins(env: NodeJS.ProcessEnv): Promise<string[]> {
  const root = nvmRoot(env);
  if (!root) return [];
  const versions = join(root, "versions", "node");
  const entries = await readdir(versions, { withFileTypes: true }).catch(() => []);
  const installed = entries.filter(entry => entry.isDirectory() && nodeVersion.test(entry.name)).map(entry => entry.name);
  if (!installed.length) return [];
  const alias = await readFile(join(root, "alias", "default"), "utf8").catch(() => "");
  const preferred = /^v?(\d+(?:\.\d+){0,2})$/.exec(alias.trim())?.[1];
  const rank = (version: string) => Number(!!preferred && (version + ".").startsWith("v" + preferred + "."));
  installed.sort((a, b) => rank(b) - rank(a) || b.localeCompare(a, "en", { numeric: true }));
  return installed.map(version => join(versions, version, "bin"));
}

/** Keep the NVM launcher and its sibling Node together for --version, login status and startup. */
export function engineCommandEnv(command: string, env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  if (process.platform === "win32" || !["codex", "claude"].includes(basename(command))) return env;
  const root = nvmRoot(env);
  const bin = dirname(command);
  const version = basename(dirname(bin));
  if (!root || !nodeVersion.test(version) || bin !== join(root, "versions", "node", version, "bin")) return env;
  return { ...env, PATH: env.PATH ? bin + delimiter + env.PATH : bin };
}
