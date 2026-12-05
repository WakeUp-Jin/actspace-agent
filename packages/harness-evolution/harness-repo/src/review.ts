import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { truncatePluginEditReview, type PluginEditReview, type PluginEditReviewChanges, type PluginEditReviewFile } from "@actspace/shared/runtime-v2";
import { canonical } from "@actspace/composition";
import type { BundlePatchOp, EditRecord, EffectiveTiming } from "./contracts.js";
import { runGit } from "./git.js";
import { readRepoAt, type RepoContent } from "./read.js";
import { harnessPaths } from "./repo.js";
import { changeKinds } from "./context-review.js";
import { touchedParts } from "./composition.js";
import { agentViewPaths, isBaseAgent } from "./agent-layout.js";

export type ReviewTiming = {
  effective: EffectiveTiming;
  /** Kernel entries this edit changes (from `classifyEffective`). */
  kernelPlugins: string[];
  /** Host entries this edit changes. */
  hostPlugins: string[];
};

export type BuildReviewInput = {
  dataRoot: string;
  edit: Pick<EditRecord, "name" | "purpose" | "branch">;
  /** The approved commit the diff is based on (design V1-02 §2). */
  approvedCommit: string;
  /** `plugin-sources/` of the running app; baseline for copied built-in plugins. */
  sourcesRoot: string;
  timing: ReviewTiming;
  context?: readonly import("@actspace/shared/runtime-v2").PluginEditReviewContextChange[];
  /** The Agent whose harness the edit changes; the review reads that Agent's part of the repository. Absent: the base. */
  agentId?: string;
  /**
   * What the file diffs and the changed paths are taken against. Default `approvedCommit`. An Agent's edit passes `main`: the
   * branch is synced with it, so the difference is exactly this edit, not the other Agents' commits made since its approval.
   */
  diffBase?: string;
};

/**
 * Repo-relative files that differ between two refs. With `agentId` the paths are that Agent's view of them
 * (`agents/<id>/context/x` is `bundles/agent-context/context/x`, other Agents' files are left out).
 */
export async function changedPathsBetween(dataRoot: string, from: string, to: string, agentId?: string): Promise<string[]> {
  const { repo } = harnessPaths(dataRoot);
  const paths = (await runGit(repo, ["diff", "--no-renames", "--name-only", "-z", from, to])).stdout.split("\0").filter(Boolean);
  return isBaseAgent(agentId) ? paths : agentViewPaths(agentId, paths);
}

export type BuildReviewResult = { ok: true; review: PluginEditReview } | { ok: false; message: string };

/**
 * What the user approves (T0.4): a one-line-per-change summary, the files with their diffs, the
 * timing, the plugins and Host capabilities involved. Files of a copied built-in plugin are diffed
 * against the built-in source, so an unchanged copy shows nothing.
 */
export async function buildReview(input: BuildReviewInput): Promise<BuildReviewResult> {
  const { repo } = harnessPaths(input.dataRoot);
  const read = async (ref: string) => {
    try {
      return await readRepoAt(input.dataRoot, ref, input.agentId);
    } catch (error) {
      return { ok: false as const, failures: [{ stage: "check" as const, message: error instanceof Error ? error.message : String(error) }] };
    }
  };
  const before = await read(input.approvedCommit);
  const after = await read(input.edit.branch);
  if (!before.ok) return { ok: false, message: `已批准的提交 ${input.approvedCommit} 读不出来：${before.failures.map((item) => item.message).join("；")}` };
  if (!after.ok) return { ok: false, message: `分支 ${input.edit.branch} 读不出来：${after.failures.map((item) => item.message).join("；")}` };
  const diffBase = input.diffBase ?? input.approvedCommit;
  const changedPaths = await changedPathsBetween(input.dataRoot, diffBase, input.edit.branch, input.agentId);
  const files = await reviewFiles(repo, diffBase, input.edit.branch, after.value, input.sourcesRoot, input.agentId);
  // Only the bundles this edit touches or adds: untouched custom plugins are not what the user is approving.
  const touched = touchedParts(changedPaths, { before: before.value.profile, after: after.value.profile });
  const involved = [...after.value.bundles].filter(([name]) => touched.bundles.has(name) || !before.value.bundles.has(name)).map(([, bundle]) => bundle);
  const hostCapabilities = [...new Set(involved.flatMap((bundle) => [...bundle.plugins.values()].flatMap((plugin) => [...plugin.manifest.host.required, ...plugin.manifest.host.optional])))].sort();
  return {
    ok: true,
    review: truncatePluginEditReview({
      kind: "plugin-edit",
      edit: input.edit.name,
      purpose: input.edit.purpose,
      summary: [...summarize(before.value, after.value, changedPaths), ...(input.context ?? []).map(change => `${({ append: "追加文本", replace: "覆盖文本", "skill-add": "新增 Skill", "skill-replace": "覆盖 Skill", delete: "删除文本改动" })[change.mode]} ${change.entryId}`)],
      kinds: changeKinds(before.value, after.value, changedPaths),
      changes: { ...reviewChanges(before.value, after.value, changedPaths), ...(input.context ? { context: input.context } : {}) },
      effective: input.timing.effective,
      hostCapabilities,
      kernelPlugins: [...input.timing.kernelPlugins],
      hostPlugins: [...input.timing.hostPlugins],
      files,
    }),
  };
}

/**
 * One Chinese sentence per change between two repository states. `changedPaths` are the files that
 * differ (repo-relative), used to tell a modified plugin from an untouched one.
 */
export function summarize(before: RepoContent, after: RepoContent, changedPaths: readonly string[]): string[] {
  const lines: string[] = [];
  const touched = (prefix: string) => changedPaths.some((path) => path.startsWith(prefix));
  for (const name of [...new Set([...before.bundles.keys(), ...after.bundles.keys()])]) {
    const a = before.bundles.get(name);
    const b = after.bundles.get(name);
    if (!a && b) lines.push(`启用插件包 ${name}：${b.package.description}`);
    else if (a && !b) {
      // A disabled or deleted bundle takes its plugins with it; one line says it all.
      lines.push(after.disabledBundles.includes(name) ? `停用插件包 ${name}` : `删除插件包 ${name}`);
      continue;
    }
    for (const dir of new Set([...(a?.plugins.keys() ?? []), ...(b?.plugins.keys() ?? [])])) {
      const pa = a?.plugins.get(dir);
      const pb = b?.plugins.get(dir);
      if (!pa && pb) lines.push(`新增插件 ${pb.manifest.id}${pb.manifest.copiedFrom ? `（复制自内置插件 ${pb.manifest.copiedFrom.plugin}）` : ""}`);
      else if (pa && !pb) lines.push(`删除插件 ${pa.manifest.id}`);
      else if (pa && pb && touched(`bundles/${name}/plugins/${dir}/`)) lines.push(`修改插件 ${pb.manifest.id}`);
    }
    if (a && b) {
      const pluginDirs = [...b.plugins.keys()].map((dir) => `bundles/${name}/plugins/${dir}/`);
      if (changedPaths.some((path) => path.startsWith(`bundles/${name}/`) && !pluginDirs.some((prefix) => path.startsWith(prefix)) && !path.endsWith("/patch.yml"))) lines.push(`修改插件包 ${name}`);
    }
  }
  const was = patchEffects(before);
  const now = patchEffects(after);
  for (const [key, effect] of now) if (was.get(key)?.value !== effect.value) lines.push(effect.line);
  for (const key of was.keys()) {
    if (now.has(key)) continue;
    const target = key.slice(key.indexOf(":") + 1);
    lines.push(key.startsWith("config:") ? `恢复 ${target} 的默认配置` : `恢复内置插件 ${target}`);
  }
  const tools = toolChanges(before, after, changedPaths);
  if (tools.added.length > 0) lines.push(`新增工具 ${tools.added.join("、")}`);
  if (tools.changed.length > 0) lines.push(`修改工具 ${tools.changed.join("、")}`);
  if (tools.removed.length > 0) lines.push(`去掉工具 ${tools.removed.join("、")}`);
  for (const name of after.disabledBundles) if (touched(`bundles/${name}/`) && !before.disabledBundles.includes(name) && !before.bundles.has(name)) lines.push(`插件包 ${name} 已写好但没有启用：它不在 harness.yml 的 bundles 里，不会加载`);
  return lines;
}

type PatchEffect = { line: string; value: string };

/** What the bundles' `patch.yml` and `harness.yml` overrides do to built-in plugins, keyed `disable:` / `replace:` / `config:` + target. */
function patchEffects(state: RepoContent): Map<string, PatchEffect> {
  const map = new Map<string, PatchEffect>();
  const add = (op: BundlePatchOp, owner: string) => {
    if ("disable" in op) map.set(`disable:${op.disable}`, { line: `停用内置插件 ${op.disable}`, value: "" });
    else if ("replace" in op) map.set(`replace:${op.replace.target}`, { line: `替换内置插件 ${op.replace.target}（用 ${owner} 的 ${op.replace.plugin.replace("./plugins/", "")}）`, value: `${owner}${op.replace.plugin}` });
    else if ("config" in op) map.set(`config:${op.config.target}`, { line: `修改 ${op.config.target} 的配置`, value: canonical(op.config.config) });
  };
  for (const [name, bundle] of state.bundles) for (const op of bundle.patch) add(op, `插件包 ${name}`);
  for (const op of state.profile.overrides) add(op, "harness.yml");
  return map;
}

/**
 * Tool changes (design V1-03 §2.4 "工具怎么算"). Added and removed count only custom plugins' own tools: a copied
 * built-in plugin provides a new version of built-in tools, and disabling it hands them back to the built-in.
 * Changed are the tools of the plugins this edit touches: a newly copied built-in plugin, or a plugin present
 * before and after whose files changed (tools it had before and still has).
 */
export function toolChanges(before: RepoContent, after: RepoContent, changedPaths: readonly string[]): PluginEditReviewChanges["tools"] {
  const own = (state: RepoContent) => new Set([...state.bundles.values()].flatMap((bundle) => [...bundle.plugins.values()].filter((plugin) => !plugin.manifest.copiedFrom).flatMap((plugin) => plugin.manifest.contributions.tools)));
  const ownBefore = own(before);
  const ownAfter = own(after);
  const added = [...ownAfter].filter((tool) => !ownBefore.has(tool)).sort();
  const removed = [...ownBefore].filter((tool) => !ownAfter.has(tool)).sort();
  const changed = new Set<string>();
  for (const [name, bundle] of after.bundles) {
    for (const [dir, plugin] of bundle.plugins) {
      const previous = before.bundles.get(name)?.plugins.get(dir);
      const tools = plugin.manifest.contributions.tools;
      if (!previous && plugin.manifest.copiedFrom) for (const tool of tools) changed.add(tool);
      else if (previous && changedPaths.some((path) => path.startsWith(`bundles/${name}/plugins/${dir}/`))) {
        for (const tool of tools) if (previous.manifest.contributions.tools.includes(tool)) changed.add(tool);
      }
    }
  }
  return { added, changed: [...changed].filter((tool) => !added.includes(tool)).sort(), removed };
}

/** The structured changes the approval card's one line is built from. Built-in targets replaced or disabled anew (or differently) by this edit. */
export function reviewChanges(before: RepoContent, after: RepoContent, changedPaths: readonly string[]): PluginEditReviewChanges {
  const was = patchEffects(before);
  const now = patchEffects(after);
  const fresh = (kind: "replace" | "disable") => [...now].filter(([key, effect]) => key.startsWith(`${kind}:`) && was.get(key)?.value !== effect.value).map(([key]) => key.slice(kind.length + 1)).sort();
  return { tools: toolChanges(before, after, changedPaths), builtins: { replaced: fresh("replace"), disabled: fresh("disable") } };
}

/** Copied built-in plugin folders (`bundles/<b>/plugins/<dir>/`) → their built-in source folder. */
function copiedFolders(state: RepoContent, sourcesRoot: string): Map<string, string> {
  const byPluginId = new Map<string, string>();
  if (existsSync(sourcesRoot)) {
    for (const id of readdirSync(sourcesRoot)) {
      const file = join(sourcesRoot, id, "source.json");
      if (existsSync(file)) byPluginId.set((JSON.parse(readFileSync(file, "utf8")) as { pluginId: string }).pluginId, join(sourcesRoot, id));
    }
  }
  const out = new Map<string, string>();
  for (const [name, bundle] of state.bundles) for (const plugin of bundle.plugins.values()) {
    const source = plugin.manifest.copiedFrom && byPluginId.get(plugin.manifest.copiedFrom.plugin);
    if (source) out.set(`bundles/${name}/plugins/${plugin.dir}/`, source);
  }
  return out;
}

async function reviewFiles(repo: string, approved: string, branch: string, after: RepoContent, sourcesRoot: string, agentId?: string): Promise<PluginEditReviewFile[]> {
  const { stdout } = await runGit(repo, ["diff", "--no-renames", "--name-status", "-z", approved, branch]);
  const all = stdout.split("\0").filter(Boolean);
  // An Agent's review lists its own part only: its files and the pool, not the root profile or other Agents' folders.
  const parts: string[] = [];
  for (let index = 0; index + 1 < all.length; index += 2) if (isBaseAgent(agentId) || agentViewPaths(agentId, [all[index + 1]!]).length > 0) parts.push(all[index]!, all[index + 1]!);
  const copied = copiedFolders(after, sourcesRoot);
  const files: PluginEditReviewFile[] = [];
  for (let index = 0; index + 1 < parts.length; index += 2) {
    const code = parts[index]!;
    const path = parts[index + 1]!;
    const status = code.startsWith("A") ? "added" : code.startsWith("D") ? "deleted" : "modified";
    const folder = status !== "deleted" ? [...copied.keys()].find((prefix) => path.startsWith(prefix)) : undefined;
    const builtinFile = folder ? join(copied.get(folder)!, ...path.slice(folder.length).split("/")) : undefined;
    if (builtinFile && existsSync(builtinFile)) {
      const diff = await diffAgainstFile(repo, builtinFile, branch, path);
      if (diff) files.push({ path, status: "modified", baseline: "builtin", diff, truncated: false });
      continue;
    }
    const raw = (await runGit(repo, ["diff", "--no-color", "--no-ext-diff", "--no-renames", approved, branch, "--", path])).stdout;
    files.push({ path, status, baseline: "approved", diff: normalizeDiff(raw, path), truncated: false });
  }
  return files;
}

/** Diff of a built-in source file against the branch version, or "" when they are identical. */
async function diffAgainstFile(repo: string, builtinFile: string, branch: string, path: string): Promise<string> {
  const blob = (await runGit(repo, ["rev-parse", `${branch}:${path}`])).stdout.trim();
  const base = (await runGit(repo, ["hash-object", "-w", "--", builtinFile])).stdout.trim();
  if (base === blob) return "";
  const raw = (await runGit(repo, ["diff", "--no-color", "--no-ext-diff", base, blob])).stdout;
  return normalizeDiff(raw, path);
}

/** Keeps the hunks and replaces git's header with `--- a/<path>` / `+++ b/<path>`. */
function normalizeDiff(raw: string, path: string): string {
  const start = raw.indexOf("\n@@");
  const body = raw.startsWith("@@") ? raw : start >= 0 ? raw.slice(start + 1) : "";
  const text = `--- a/${path}\n+++ b/${path}\n${body}`;
  return text.endsWith("\n") ? text.slice(0, -1) : text;
}
