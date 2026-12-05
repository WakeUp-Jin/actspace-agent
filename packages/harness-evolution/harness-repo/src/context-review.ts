import { parseDocument } from "yaml";
import { checkContextTemplateVariables, contextFilePathToEntryId, parseContextTextFile } from "@actspace/context-texts";
import { DEFAULT_CONTEXT_RESIDENT_LIMIT, type ContextTextBundle, type ContextTextEntryDetail, type ContextTextsService, type ContextTextsView, type ContextTextWarning, type EvolutionChangeKind } from "@actspace/shared";
import type { PluginEditReviewContextChange } from "@actspace/shared/runtime-v2";
import type { EditFailure } from "./contracts.js";
import type { RepoContent, RepoSource } from "./read.js";

export function contextBundleNamesInRepo(repo: RepoContent): Set<string> {
  return new Set([...repo.bundles].filter(([, bundle]) => bundle.files.some(file => file.startsWith("context/"))).map(([name]) => name));
}

/** File ownership determines kinds, including deleted plugins and old commits. */
export function changeKinds(before: RepoContent, after: RepoContent, paths: readonly string[]): EvolutionChangeKind[] {
  const kinds = new Set<EvolutionChangeKind>();
  for (const path of paths) {
    if (/^agents\/[^/]+\/context\//.test(path)) { kinds.add("context"); continue; }
    const match = /^bundles\/([^/]+)\/(context|plugins)(?:\/([^/]+))?\//.exec(path);
    if (!match) continue;
    if (match[2] === "context") { kinds.add("context"); continue; }
    const plugin = after.bundles.get(match[1]!)?.plugins.get(match[3]!) ?? before.bundles.get(match[1]!)?.plugins.get(match[3]!);
    if (plugin) kinds.add(plugin.manifest.contributions.tools.length > 0 ? "tool-plugin" : "auxiliary-plugin");
  }
  return ["context", "tool-plugin", "auxiliary-plugin"].filter(kind => kinds.has(kind as EvolutionChangeKind)) as EvolutionChangeKind[];
}

export type ContextCheck = { bundles: ContextTextBundle[]; view: ContextTextsView; failures: EditFailure[]; warnings: readonly ContextTextWarning[] };

/** Candidate files feed the live registry's read-only builder; this module never merges texts. */
export async function checkContextFiles(input: {
  repo: RepoContent; source: RepoSource; changedPaths: readonly string[]; texts: ContextTextsService;
  /** The target's approved texts, when the builder belongs to the Host rather than this Agent. */
  current?: ContextTextsView;
}): Promise<ContextCheck> {
  const { repo, source, texts } = input;
  const current = input.current ?? texts;
  const failures: EditFailure[] = [];
  const snapshot = current.snapshot();
  const touched = new Set(input.changedPaths.flatMap(path => /^bundles\/([^/]+)\//.exec(path)?.[1] ?? []));
  if (input.changedPaths.includes("harness.yml")) for (const name of contextBundleNamesInRepo(repo)) if (!snapshot.bundles.some(bundle => bundle.name === name)) touched.add(name);
  const changed = new Set(input.changedPaths);
  const newTools = new Set([...repo.bundles].filter(([name]) => touched.has(name)).flatMap(([, bundle]) => [...bundle.plugins.values()].filter(plugin => input.changedPaths.some(path => path.startsWith(`bundles/${bundle.package.name}/plugins/${plugin.dir}/`))).flatMap(plugin => plugin.manifest.contributions.tools)));
  const bundles: ContextTextBundle[] = [];
  const fail = (file: string, message: string, nextStep: string) => failures.push({ stage: "check", file, message, nextStep });
  for (const [order, name] of repo.profile.bundles.entries()) {
    const bundle = repo.bundles.get(name)!;
    const candidate: ContextTextBundle = { name, order, files: [], skills: [] };
    const files: import("@actspace/shared").ContextTextFile[] = [];
    const skills: import("@actspace/shared").ContextTextSkill[] = [];
    for (const path of bundle.files.filter(file => file.startsWith("context/"))) {
      const file = `bundles/${name}/${path}`;
      const involved = touched.has(name);
      const skillAsset = /^context\/skills\/([^/]+)\/(.+)$/.exec(path);
      if (skillAsset && skillAsset[2] !== "SKILL.md") {
        if (involved && !bundle.files.includes(`context/skills/${skillAsset[1]}/SKILL.md`)) fail(file, `这个文件在 Skill 目录 context/skills/${skillAsset[1]}/ 里，但这个目录没有 SKILL.md。`, `在 context/skills/${skillAsset[1]}/ 下添加 SKILL.md，开头写 name（和目录名相同）和 description。`);
        continue;
      }
      let target: ContextTextEntryDetail | undefined;
      try {
        const entryId = contextFilePathToEntryId(path, name);
        if (/^system\/host\/(workspace-instructions|project-instructions)(\/|$)/.test(entryId)) throw new Explained(`这个文件指向项目里的规则（${entryId}）。项目规则属于项目，不在上下文文件的范围内。`, "要改项目规则，在项目仓库里改它的文件。上下文文件只能改内置文本、全局规则（system/host/user-instructions、system/host/shared-user-instructions）和 Skill。");
        target = current.entry(entryId);
        const sourceText = await source.read(file);
        if (skillAsset) {
          const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(sourceText);
          const doc = match ? parseDocument(match[1]!, { schema: "failsafe", uniqueKeys: true }) : undefined;
          const header = doc && doc.errors.length === 0 ? doc.toJS() as Record<string, unknown> : undefined;
          const problems = !header ? ["开头没有用 --- 包起来的头部，或者头部的 YAML 写得不对"]
            : [...(header.name !== skillAsset[1] ? [`name 是 ${JSON.stringify(header.name ?? null)}，要和目录名 ${skillAsset[1]} 相同`] : []), ...(typeof header.description !== "string" || !header.description.trim() ? ["description 缺失或者是空的"] : [])];
          if (problems.length) throw new Explained(`SKILL.md 的开头格式不对：${problems.join("；")}。`, "改好 SKILL.md 开头的头部：name 和目录名相同，description 写一句话说明什么时候用这个 Skill。");
          const base = header!.base;
          if (base !== undefined && (typeof base !== "string" || !/^[a-f0-9]{12}$/.test(base))) throw new Explained(`Skill 的 base 是 ${JSON.stringify(base)}，不是 12 位小写十六进制。`, `base 填原 SKILL.md 整个文件的摘要：用 harness_inspect 的 context 查询，entry 填 ${entryId}，抄 defaultDigest。`);
          if (involved && target?.defaultDigest !== undefined && (!base || (changed.has(file) && base !== target.defaultDigest))) fail(file, defaultProblem(target, typeof base === "string" ? base : undefined), `复制原 Skill 的整个目录进这个包，读一遍上面的默认 SKILL.md，改完后把 SKILL.md 开头的 base 改成 ${target.defaultDigest}。`);
          skills.push({ entryId, path, text: sourceText, description: header!.description as string, ...(typeof base === "string" ? { base } : {}) });
          continue;
        }
        const parsed = parseContextTextFile(sourceText);
        const ownSystem = path === "context/system.md";
        const tool = /^tool\/([^/]+)\//.exec(entryId)?.[1];
        const newTool = tool !== undefined && newTools.has(tool) && !current.entry(`tool/${tool}/description`);
        if (involved) {
          if (ownSystem && parsed.mode !== "append") fail(file, `context/system.md 只能 append，这个文件写的是 ${parsed.mode}。`, "要改现有的系统提示段，覆盖那一段：写 context/system/<段 id>.md，例如 context/system/core/safety.md。");
          if (!target && !ownSystem && !newTool) {
            const ids = current.list().map(entry => entry.id);
            const near = nearbyIds(ids, entryId);
            const toolOff = tool !== undefined && !current.entry(`tool/${tool}/description`);
            fail(file, toolOff ? `目标工具 ${tool} 没有启用，现在拿不到它的说明。` : `文本条目 ${entryId} 不存在。`, `${toolOff ? "先启用目标工具；" : ""}检查路径是不是写错了，名字相近的 id：${near.join("、") || "无"}。可以用 harness_inspect 的 context 查询确认现有的 id。${entryId.startsWith("skills/") ? "项目里的 Skill 不在范围内，这里只能改全局和官方的 Skill。" : ""}`);
          }
          if (newTool && parsed.mode !== "append") fail(file, `${tool} 是这次修改里新写的工具，它的说明只能追加，这个文件写的是 replace。`, "要改新工具的说明，直接改它的插件代码。参数说明和变量等它生效时再检查。");
          if (target && parsed.mode === "replace" && changed.has(file) && parsed.base !== target.defaultDigest) fail(file, defaultProblem(target, parsed.base), `读一遍上面的默认文本，按需要更新覆盖的内容，再把 base 改成 ${target.defaultDigest}。`);
          if (target?.owner.kind === "user-file" && !target.owner.exists && parsed.mode === "replace") fail(file, `全局规则文件 ${target.owner.path} 不存在，没有内容可以覆盖。`, "改成 mode: append，追加的内容会作为这份规则的内容。");
          if (tool && !parsed.text.trim()) fail(file, "工具说明和参数说明不能为空，这个文件的正文是空的。", "写入说明文字。只有系统提示段可以覆盖成空。");
          if (target) {
            const variables = checkContextTemplateVariables(parsed.text, target.variables);
            if (variables.unknown.length) fail(file, `用了这个条目没有声明的变量：${variables.unknown.join("、")}。`, `这个条目可用的变量：${target.variables.join("、") || "无"}。删掉或者改正变量名；变量写成 {{名字}}。`);
          }
        }
        files.push({ entryId, path, ...parsed });
      } catch (error) {
        if (!involved) continue;
        if (error instanceof Explained) { fail(file, error.message, error.nextStep); continue; }
        fail(file, `${error instanceof Error ? error.message : String(error)}${target && /base/.test(String(error)) ? `\n${defaultProblem(target)}` : ""}`, `检查文件路径和开头的格式：文件开头是用 --- 包起来的头部，mode 写 append 或 replace，覆盖还要写 base。名字相近的 id：${nearbyIds(current.list().map(entry => entry.id), path.replace(/^context\//, "").replace(/\.md$/, "")).join("、") || "无"}。`);
      }
    }
    if (files.length || skills.length) bundles.push({ ...candidate, files, skills });
  }
  const configured = [...repo.profile.bundles.flatMap(name => repo.bundles.get(name)?.patch ?? []), ...repo.profile.overrides].reverse().find(op => "config" in op && op.config.target === "context-files");
  const config = configured && "config" in configured ? configured.config.config : undefined;
  const residentLimit = config && typeof config === "object" && !Array.isArray(config) && "residentLimit" in config && typeof config.residentLimit === "number" ? config.residentLimit : input.current ? DEFAULT_CONTEXT_RESIDENT_LIMIT : undefined;
  const view = texts.preview(bundles, residentLimit === undefined ? undefined : { residentLimit });
  const conflicts = new Set<string>();
  for (const warning of view.snapshot().warnings) {
    if (warning.code !== "replace-conflict") continue;
    const target = view.entry(warning.entryId ?? "");
    const replacements = target?.contributions.filter(item => item.mode !== "append") ?? [];
    const involved = replacements.find(item => touched.has(item.bundle));
    const name = involved?.bundle ?? (warning.bundle && touched.has(warning.bundle) ? warning.bundle : undefined);
    if (!name || conflicts.has(warning.entryId ?? warning.message)) continue;
    conflicts.add(warning.entryId ?? warning.message);
    const others = [...new Set(replacements.filter(item => item.bundle !== name).map(item => item.bundle))];
    fail(`bundles/${name}/${involved?.path ?? warning.path ?? "context/"}`, warning.message, `改已经覆盖它的包里的文件（${others.join("、") || "见上面的提醒"}），或者把这个文件改成追加（mode: append）。要换成这个包的覆盖，先停用那个包。`);
  }
  if ((touched.size || changed.has("harness.yml")) && view.snapshot().resident.used > view.snapshot().resident.limit) {
    const resident = view.snapshot().resident;
    const currentUsage = snapshot.resident.used < 0 ? `当前启用的包让常驻文本净减少 ${-snapshot.resident.used} 字符` : `现在已用 ${snapshot.resident.used} 字符`;
    fail("harness.yml", `常驻文本超过上限：${currentUsage}，上限 ${resident.limit} 字符，这次要增加 ${resident.used - snapshot.resident.used} 字符。`, "有两个办法：把只在某些任务里有用的内容改写成 Skill（Skill 正文不占常驻长度）；或者把已有的常驻文本改短、删掉。");
  }
  return { bundles, view, failures, warnings: view.snapshot().warnings };
}

function defaultProblem(target: ContextTextEntryDetail, base?: string): string {
  return `${base === undefined ? "覆盖没有写 base" : `覆盖的 base 是 ${base}`}，现在的默认文本的摘要是 ${target.defaultDigest}，两者对不上。现在的默认文本是：\n${target.defaultText}`;
}
/** A check failure whose next step is specific to the problem. */
class Explained extends Error { constructor(message: string, readonly nextStep: string) { super(message); } }
function nearbyIds(ids: string[], id: string): string[] { return ids.sort((a, b) => similarity(b, id) - similarity(a, id)).slice(0, 5); }
function similarity(a: string, b: string): number { let n = 0; while (n < a.length && a[n] === b[n]) n++; return n; }

/** Work follows changed paths, plus registered contributions when the enabled profile changes; no Session history reads. */
export function contextReviewChanges(before: ContextTextsView, after: ContextTextsView, paths: readonly string[]): PluginEditReviewContextChange[] {
  const owners = new Map<string, Set<string>>();
  const touch = (id: string, bundle: string) => {
    if (!owners.has(id)) owners.set(id, new Set());
    owners.get(id)!.add(bundle);
  };
  for (const path of paths) {
    const match = /^bundles\/([^/]+)\/(context\/.*)$/.exec(path);
    if (!match) continue;
    try {
      const asset = /^context\/skills\/([^/]+)\//.exec(match[2]!);
      touch(asset ? `skills/${asset[1]}` : contextFilePathToEntryId(match[2]!, match[1]), match[1]!);
    } catch { /* Invalid paths are handled by the file check. */ }
  }
  if (paths.includes("harness.yml")) {
    for (const id of new Set([...before.list(), ...after.list()].map(entry => entry.id))) {
      const old = before.entry(id), next = after.entry(id);
      const oldBundles = new Set(old?.contributions.map(item => item.bundle));
      const nextBundles = new Set(next?.contributions.map(item => item.bundle));
      const toggled = [...new Set([...oldBundles, ...nextBundles])].filter(name => oldBundles.has(name) !== nextBundles.has(name));
      for (const name of toggled) touch(id, name);
      // Reordering appends can change the final text without adding or removing a contribution.
      if (!toggled.length && old?.finalText !== next?.finalText && old?.contributions.some((item, index) => item.bundle !== next?.contributions[index]?.bundle)) {
        for (const name of nextBundles) touch(id, name);
      }
    }
  }
  return [...owners.keys()].sort().flatMap(entryId => {
    const old = before.entry(entryId);
    const next = after.entry(entryId);
    const involved = (item: { bundle: string }) => owners.get(entryId)!.has(item.bundle);
    const contribution = next?.contributions.find(involved);
    if (!contribution && !old?.contributions.some(involved)) return [];
    const defaultText = next?.defaultText ?? old?.defaultText ?? "";
    const finalText = next?.finalText ?? defaultText;
    const mode = contribution?.mode ?? "delete";
    return [{ entryId, mode, defaultText, finalText, diff: textDiff(entryId, defaultText, finalText), residentDelta: (next?.residentDelta ?? 0) - (old?.residentDelta ?? 0) }];
  });
}

/** Whole-text unified hunk; truncation is owned by the shared review budget. */
function textDiff(id: string, before: string, after: string): string {
  if (before === after) return "";
  const lines = (text: string) => text === "" ? [] : text.split("\n");
  const a = lines(before), b = lines(after);
  return [`--- a/${id}`, `+++ b/${id}`, `@@ -${a.length ? 1 : 0},${a.length} +${b.length ? 1 : 0},${b.length} @@`, ...a.map(line => `-${line}`), ...b.map(line => `+${line}`)].join("\n");
}
