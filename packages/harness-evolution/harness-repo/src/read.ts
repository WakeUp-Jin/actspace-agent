import { existsSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { basename, join, posix, relative, sep } from "node:path";
import type { BundlePackage, BundlePatchOp, CustomPluginManifest, EditFailure, HarnessProfile } from "./contracts.js";
import { runGit } from "./git.js";
import { AGENT_CONTEXT_BUNDLE, agentProfileFile, agentView, isBaseAgent, assertAgentId } from "./agent-layout.js";
import { harnessPaths, INITIAL_PROFILE } from "./repo.js";
import { parseBundlePackage, parseManifest, parsePatch, parseProfile } from "./validate.js";

export type PluginContent = {
  /** Folder under `plugins/`. */
  dir: string;
  manifest: CustomPluginManifest;
  /** Entry file relative to the plugin folder (`manifest.entry`, default `plugin.ts`). */
  entry: string;
  /** Every file in the plugin folder, relative to it, sorted. */
  files: string[];
};

export type BundleContent = {
  package: BundlePackage;
  patch: BundlePatchOp[];
  /** Plugins referenced by `patch.yml`, by folder name. */
  plugins: Map<string, PluginContent>;
  /** Every file in the bundle folder, relative to it, sorted. */
  files: string[];
};

export type RepoContent = {
  profile: HarnessProfile;
  /** Enabled bundles, in `harness.yml` order. */
  bundles: Map<string, BundleContent>;
  /** Folders under `bundles/` not listed in `harness.yml`: written but not enabled. */
  disabledBundles: string[];
};

export type ReadRepoResult = { ok: true; value: RepoContent } | { ok: false; failures: EditFailure[] };

/** Where files come from: a commit or a folder on disk. Paths are repo-relative with `/`. */
export type RepoSource = {
  /** Every file path under `bundles/` plus top-level files. */
  list(): Promise<string[]>;
  read(path: string): Promise<string>;
};

/**
 * Reads `harness.yml` and every enabled bundle at `ref` of the Harness repository. With `agentId` it reads that Agent's
 * part: `agents/<id>/harness.yml` (an Agent without one starts from the built-in Harness) and its `context/` as the last package.
 */
export function readRepoAt(dataRoot: string, ref: string, agentId?: string): Promise<ReadRepoResult> {
  return readRepo(gitSource(harnessPaths(dataRoot).repo, ref), agentId === undefined ? undefined : { agentId });
}

/** Same parsing as `readRepoAt`, files from a worktree on disk. */
export function readWorktree(dir: string, agentId?: string): Promise<ReadRepoResult> {
  return readRepo(diskSource(dir), agentId === undefined ? undefined : { agentId });
}

/** `package.json` and `patch.yml` of the package made from an Agent's `context/` folder. */
const AGENT_CONTEXT_PACKAGE = `${JSON.stringify({ name: AGENT_CONTEXT_BUNDLE, version: "1.0.0", description: "这个 Agent 自己的上下文文本", type: "module" }, null, 2)}\n`;
const AGENT_CONTEXT_PATCH = "[]\n";
export const AGENT_CONTEXT_FILES = { "package.json": AGENT_CONTEXT_PACKAGE, "patch.yml": AGENT_CONTEXT_PATCH } as const;

/**
 * One Agent's view of a repository source: its `harness.yml` is `harness.yml` (an Agent without one reads as an empty profile),
 * its `context/` folder is the package `agent-context`, everything else of other Agents is hidden.
 */
export function agentSource(source: RepoSource, agentId: string): RepoSource {
  assertAgentId(agentId);
  const profile = agentProfileFile(agentId);
  return {
    async list() {
      const all = (await source.list()).filter(path => !path.startsWith(`bundles/${AGENT_CONTEXT_BUNDLE}/`));
      const mapped = all.flatMap(path => agentView(agentId, path) ?? []);
      const files = new Set(mapped);
      files.add("harness.yml");
      if (mapped.some(path => path.startsWith(`bundles/${AGENT_CONTEXT_BUNDLE}/context/`))) for (const name of Object.keys(AGENT_CONTEXT_FILES)) files.add(`bundles/${AGENT_CONTEXT_BUNDLE}/${name}`);
      return [...files];
    },
    async read(path) {
      if (path === "harness.yml") return source.read(profile).catch(() => INITIAL_PROFILE);
      const context = new RegExp(`^bundles/${AGENT_CONTEXT_BUNDLE}/(.+)$`).exec(path)?.[1];
      if (context !== undefined) return context in AGENT_CONTEXT_FILES ? AGENT_CONTEXT_FILES[context as keyof typeof AGENT_CONTEXT_FILES] : source.read(`agents/${agentId}/${context}`);
      return source.read(path);
    },
  };
}

export function gitSource(repo: string, ref: string): RepoSource {
  return {
    async list() {
      const { stdout } = await runGit(repo, ["ls-tree", "-r", "-z", "--name-only", ref]);
      return stdout.split("\0").filter(Boolean);
    },
    async read(path) {
      return (await runGit(repo, ["show", `${ref}:${path}`])).stdout;
    },
  };
}

export function diskSource(dir: string): RepoSource {
  return {
    async list() {
      const top = (await readdir(dir, { withFileTypes: true })).filter((entry) => entry.isFile()).map((entry) => entry.name);
      const bundles = existsSync(join(dir, "bundles")) ? await walk(dir, join(dir, "bundles")) : [];
      const agents = existsSync(join(dir, "agents")) ? await walk(dir, join(dir, "agents")) : [];
      return [...top, ...bundles, ...agents];
    },
    read(path) {
      return readFile(join(dir, ...path.split("/")), "utf8");
    },
  };
}

/** Reads one bundle folder on disk (its name is the folder name), with the same rules as `readRepo`. */
export async function readBundleFolder(dir: string): Promise<{ ok: true; value: BundleContent } | { ok: false; failures: EditFailure[] }> {
  const name = basename(dir);
  const files = (await walk(dir, dir)).sort();
  const failures: EditFailure[] = [];
  const source: RepoSource = { list: async () => files.map((file) => `bundles/${name}/${file}`), read: (path) => readFile(join(dir, ...path.split("/").slice(2)), "utf8") };
  const bundle = await readBundle(source, name, files, failures);
  return bundle && failures.length === 0 ? { ok: true, value: bundle } : { ok: false, failures };
}

/** Every file under `dir`, relative to `root`, with `/`. Skips `.git` and `.DS_Store`. */
export async function walk(root: string, dir: string): Promise<string[]> {
  const out: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (entry.name === ".DS_Store" || entry.name === ".git") continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await walk(root, full)));
    else if (entry.isFile()) out.push(relative(root, full).split(sep).join("/"));
  }
  return out;
}

/** Parses a repository from any source and applies the cross-file rules of T2.6. */
export function readRepo(source: RepoSource, options: { agentId?: string } = {}): Promise<ReadRepoResult> {
  return isBaseAgent(options.agentId) ? readView(source, false) : readView(agentSource(source, options.agentId), true);
}

async function readView(source: RepoSource, agentMode: boolean): Promise<ReadRepoResult> {
  const all = (await source.list()).sort();
  const failures: EditFailure[] = [];
  if (!all.includes("harness.yml")) {
    return { ok: false, failures: [{ stage: "check", file: "harness.yml", message: "仓库里没有 harness.yml。", nextStep: "在仓库根目录写回 harness.yml（bundles: [] 和 overrides: []）。" }] };
  }
  const profile = parseProfile(await source.read("harness.yml"), "harness.yml");
  if (!profile.ok) return profile;

  const folders = [...new Set(all.filter((path) => path.startsWith("bundles/")).map((path) => path.split("/")[1]!))].sort();
  const bundles = new Map<string, BundleContent>();
  // The name belongs to an Agent's own context folder; a real package under it (or enabling it) would be shadowed by that.
  const agentContext = agentMode && all.some((path) => path.startsWith(`bundles/${AGENT_CONTEXT_BUNDLE}/context/`)) && !profile.value.bundles.includes(AGENT_CONTEXT_BUNDLE);
  if (profile.value.bundles.includes(AGENT_CONTEXT_BUNDLE) || (!agentMode && folders.includes(AGENT_CONTEXT_BUNDLE))) {
    failures.push({ stage: "check", file: "harness.yml", message: `插件包名 "${AGENT_CONTEXT_BUNDLE}" 是保留的：它是每个 Agent 自己的 context/ 文件夹的名字。`, nextStep: `把 bundles/${AGENT_CONTEXT_BUNDLE}/ 改个名字，并从 harness.yml 的 bundles 里去掉它；只改文本的话写在 agents/<agentId>/context/ 下。` });
  }
  for (const name of profile.value.bundles) {
    const root = `bundles/${name}/`;
    const files = all.filter((path) => path.startsWith(root)).map((path) => path.slice(root.length));
    if (files.length === 0) {
      failures.push({ stage: "check", file: "harness.yml", message: `harness.yml 启用了插件包 "${name}"，但 bundles/${name}/ 不存在。`, nextStep: `建好 bundles/${name}/，或者从 harness.yml 的 bundles 里删掉 "${name}"。` });
      continue;
    }
    const bundle = await readBundle(source, name, files, failures);
    if (bundle) bundles.set(name, bundle);
  }
  if (agentContext) {
    const root = `bundles/${AGENT_CONTEXT_BUNDLE}/`;
    const bundle = await readBundle(source, AGENT_CONTEXT_BUNDLE, all.filter((path) => path.startsWith(root)).map((path) => path.slice(root.length)), failures);
    if (bundle) bundles.set(AGENT_CONTEXT_BUNDLE, bundle);
  }
  if (failures.length > 0) return { ok: false, failures };
  // `agent-context` is the Agent's last package: it joins the enabled list here (the profile file is not rewritten).
  const profileValue = agentContext ? { ...profile.value, bundles: [...profile.value.bundles, AGENT_CONTEXT_BUNDLE] } : profile.value;
  return { ok: true, value: { profile: profileValue, bundles, disabledBundles: folders.filter((name) => !profileValue.bundles.includes(name)) } };
}

async function readBundle(source: RepoSource, name: string, files: string[], failures: EditFailure[]): Promise<BundleContent | undefined> {
  const root = `bundles/${name}`;
  const required = (file: string): boolean => {
    if (files.includes(file)) return true;
    failures.push({ stage: "check", file: `${root}/${file}`, message: `插件包 "${name}" 缺少 ${file}。`, nextStep: `在 ${root}/ 里写好 ${file}，格式见 actspace-docs。` });
    return false;
  };
  if (!required("package.json") || !required("patch.yml")) return undefined;
  const pkg = parseBundlePackage(await source.read(`${root}/package.json`), `${root}/package.json`, name);
  const patch = parsePatch(await source.read(`${root}/patch.yml`), `${root}/patch.yml`);
  if (!pkg.ok) failures.push(...pkg.failures);
  if (!patch.ok) failures.push(...patch.failures);
  if (!pkg.ok || !patch.ok) return undefined;

  const plugins = new Map<string, PluginContent>();
  for (const op of patch.value) {
    const pluginPath = "insert" in op ? op.insert.plugin : "replace" in op ? op.replace.plugin : undefined;
    if (pluginPath === undefined) continue;
    const dir = posix.basename(pluginPath);
    if (plugins.has(dir)) continue;
    const prefix = `plugins/${dir}/`;
    const pluginFiles = files.filter((file) => file.startsWith(prefix)).map((file) => file.slice(prefix.length));
    if (pluginFiles.length === 0) {
      failures.push({ stage: "check", file: `${root}/patch.yml`, message: `patch.yml 指向的 ${pluginPath} 不存在。`, nextStep: `建好 ${root}/plugins/${dir}/，或者改正 patch.yml 里的 plugin 路径。` });
      continue;
    }
    if (!pluginFiles.includes("manifest.json")) {
      failures.push({ stage: "check", file: `${root}/${prefix}manifest.json`, message: `插件 ${dir} 缺少 manifest.json。`, nextStep: `在 ${root}/${prefix} 里写好 manifest.json，格式见 actspace-docs。` });
      continue;
    }
    const manifestFile = `${root}/${prefix}manifest.json`;
    const manifest = parseManifest(await source.read(manifestFile), manifestFile, name);
    if (!manifest.ok) { failures.push(...manifest.failures); continue; }
    const entry = manifest.value.entry ?? "plugin.ts";
    if (!pluginFiles.includes(entry)) {
      failures.push({
        stage: "check",
        file: `${root}/${prefix}${entry}`,
        message: `插件 ${dir} 缺少入口文件 ${entry}。`,
        nextStep: manifest.value.entry === undefined ? `在 ${root}/${prefix} 里写 plugin.ts，导出 apply(ctx, config)；或者在 manifest.json 的 entry 里写入口文件的路径。` : `把 manifest.json 的 entry 改成实际的入口文件，或者建好 ${entry}。`,
      });
      continue;
    }
    plugins.set(dir, { dir, manifest: manifest.value, entry, files: pluginFiles.sort() });
  }
  return { package: pkg.value, patch: patch.value, plugins, files };
}
