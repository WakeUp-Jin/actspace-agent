import { parseDocument } from "yaml";
import { checkContextTemplateVariables, contextFilePathToEntryId, parseContextTextFile } from "@actspace/context-texts";
import type { ContextTextBundle, ContextTextEntryDetail, ContextTextsService, ContextTextsView, ContextTextWarning, EvolutionChangeKind } from "@actspace/shared";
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
}): Promise<ContextCheck> {
  const { repo, source, texts } = input;
  const failures: EditFailure[] = [];
  const snapshot = texts.snapshot();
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
        if (involved && !bundle.files.includes(`context/skills/${skillAsset[1]}/SKILL.md`)) fail(file, "Skill 目录缺少 SKILL.md。", "在同目录添加带 name、description 的 SKILL.md。");
        continue;
      }
      let target: ContextTextEntryDetail | undefined;
      try {
        const entryId = contextFilePathToEntryId(path, name);
        if (/^system\/host\/(workspace-instructions|project-instructions)(\/|$)/.test(entryId)) throw new Error("项目规则不在上下文修改范围内；请在项目仓库中修改。");
        target = texts.entry(entryId);
        const sourceText = await source.read(file);
        if (skillAsset) {
          const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(sourceText);
          const doc = match ? parseDocument(match[1]!, { schema: "failsafe", uniqueKeys: true }) : undefined;
          const header = doc?.toJS() as Record<string, unknown> | undefined;
          if (!header || doc!.errors.length > 0 || header.name !== skillAsset[1] || typeof header.description !== "string" || !header.description.trim()) throw new Error("Skill 格式错误：SKILL.md 需要 frontmatter，name 与目录 id 相同，description 不能为空。");
          const base = header.base;
          if (base !== undefined && (typeof base !== "string" || !/^[a-f0-9]{12}$/.test(base))) throw new Error("Skill base 必须是默认 SKILL.md 全文摘要（12 位小写十六进制）。");
          if (involved && target && (!base || (changed.has(file) && base !== target.defaultDigest))) fail(file, defaultProblem(target), "复制原 Skill 整个目录，阅读默认 SKILL.md 后填写当前摘要 base。");
          skills.push({ entryId, path, text: sourceText, description: header.description, ...(typeof base === "string" ? { base } : {}) });
          continue;
        }
        const parsed = parseContextTextFile(sourceText);
        const ownSystem = path === "context/system.md";
        const tool = /^tool\/([^/]+)\//.exec(entryId)?.[1];
        const newTool = tool !== undefined && newTools.has(tool) && !texts.entry(`tool/${tool}/description`);
        if (involved) {
          if (ownSystem && parsed.mode !== "append") fail(file, "context/system.md 只能 append。", "要改现有系统提示段，请覆盖对应的 system/<段 id>.md。");
          if (!target && !ownSystem && !newTool) {
            const ids = texts.list().map(entry => entry.id);
            const near = nearbyIds(ids, entryId);
            fail(file, tool && !texts.entry(`tool/${tool}/description`) ? `目标工具 ${tool} 没有启用。` : `文本条目 ${entryId} 不存在。`, `项目规则和项目 Skill 不在修改范围内。${tool ? "先启用目标工具；" : ""}检查路径，名字相近的 id：${near.join("、") || "无"}。`);
          }
          if (newTool && parsed.mode !== "append") fail(file, "这次新写的工具只能追加文本，不能覆盖。", "新工具的默认说明请直接改插件代码；参数和变量在生效时检查。");
          if (target && parsed.mode === "replace" && changed.has(file) && parsed.base !== target.defaultDigest) fail(file, defaultProblem(target), "读默认文本，更新覆盖内容，并把 base 改成当前摘要。");
          if (target?.owner.kind === "user-file" && !target.owner.exists && parsed.mode === "replace") fail(file, "全局规则文件不存在，不能覆盖。", "改用 mode: append。");
          if (tool && !parsed.text.trim()) fail(file, "工具说明和参数说明不能为空。", "写入说明文字；只有系统提示段可以覆盖成空。");
          if (target) {
            const variables = checkContextTemplateVariables(parsed.text, target.variables);
            if (variables.unknown.length) fail(file, `使用了未声明的变量：${variables.unknown.join("、")}。`, `可用变量：${target.variables.join("、") || "无"}。删除或改正变量名。`);
          }
        }
        files.push({ entryId, path, ...parsed });
      } catch (error) {
        if (involved) fail(file, `${error instanceof Error ? error.message : String(error)}${target && /base/.test(String(error)) ? `\n${defaultProblem(target)}` : ""}`, `检查文件路径与格式；普通文本以 frontmatter 开头，mode 只能 append 或 replace，覆盖还需当前 base。项目内容请在项目仓库修改。名字相近的 id：${nearbyIds(texts.list().map(entry => entry.id), path.replace(/^context\//, "").replace(/\.md$/, "")).join("、") || "无"}。`);
      }
    }
    if (files.length || skills.length) bundles.push({ ...candidate, files, skills });
  }
  const configured = [...repo.profile.bundles.flatMap(name => repo.bundles.get(name)?.patch ?? []), ...repo.profile.overrides].reverse().find(op => "config" in op && op.config.target === "context-files");
  const config = configured && "config" in configured ? configured.config.config : undefined;
  const residentLimit = config && typeof config === "object" && !Array.isArray(config) && "residentLimit" in config && typeof config.residentLimit === "number" ? config.residentLimit : undefined;
  const view = texts.preview(bundles, residentLimit === undefined ? undefined : { residentLimit });
  const conflicts = new Set<string>();
  for (const warning of view.snapshot().warnings) {
    if (warning.code !== "replace-conflict") continue;
    const target = view.entry(warning.entryId ?? "");
    const replacements = target?.contributions.filter(item => item.mode === "replace" || item.mode === "skill-replace") ?? [];
    const involved = replacements.find(item => touched.has(item.bundle));
    const name = involved?.bundle ?? (warning.bundle && touched.has(warning.bundle) ? warning.bundle : undefined);
    if (!name || conflicts.has(warning.entryId ?? warning.message)) continue;
    conflicts.add(warning.entryId ?? warning.message);
    fail(`bundles/${name}/${involved?.path ?? warning.path ?? "context/"}`, warning.message, `条目已被启用的包覆盖：${replacements.map(item => item.bundle).join("、") || warning.bundle || "见提醒"}。修改已有覆盖或先停用冲突包。`);
  }
  if ((touched.size || changed.has("harness.yml")) && view.snapshot().resident.used > view.snapshot().resident.limit) {
    const resident = view.snapshot().resident;
    fail("harness.yml", `常驻文本超过上限：已用 ${snapshot.resident.used}，上限 ${resident.limit}，这次要加 ${resident.used - snapshot.resident.used}。`, "把仅部分任务需要的内容改写成 Skill，或者把已有常驻文本改短。");
  }
  return { bundles, view, failures, warnings: view.snapshot().warnings };
}

function defaultProblem(target: ContextTextEntryDetail): string { return `覆盖 base 与当前默认文本不符。当前摘要：${target.defaultDigest}。默认文本：\n${target.defaultText}`; }
function nearbyIds(ids: string[], id: string): string[] { return ids.sort((a, b) => similarity(b, id) - similarity(a, id)).slice(0, 5); }
function similarity(a: string, b: string): number { let n = 0; while (n < a.length && a[n] === b[n]) n++; return n; }

export function contextReviewChanges(before: ContextTextsView, after: ContextTextsView, paths: readonly string[]): PluginEditReviewContextChange[] {
  const ids = new Set(paths.flatMap(path => {
    const match = /^bundles\/([^/]+)\/(context\/.*)$/.exec(path);
    if (!match) return [];
    try {
      const asset = /^context\/skills\/([^/]+)\//.exec(match[2]!);
      return [asset ? `skills/${asset[1]}` : contextFilePathToEntryId(match[2]!, match[1])];
    } catch { return []; }
  }));
  return [...ids].sort().map(entryId => {
    const old = before.entry(entryId);
    const next = after.entry(entryId);
    const defaultText = next?.defaultText ?? old?.defaultText ?? "";
    const finalText = next?.finalText ?? defaultText;
    const changedBundleNames = new Set(paths.flatMap(path => /^bundles\/([^/]+)\/context\//.exec(path)?.[1] ?? []));
    const contribution = next?.contributions.find(item => changedBundleNames.has(item.bundle));
    const mode = contribution?.mode ?? "delete";
    return { entryId, mode, defaultText, finalText, diff: textDiff(entryId, defaultText, finalText), residentDelta: (next?.residentDelta ?? 0) - (old?.residentDelta ?? 0) };
  });
}

/** Whole-text unified hunk; truncation is owned by the shared review budget. */
function textDiff(id: string, before: string, after: string): string {
  if (before === after) return "";
  const lines = (text: string) => text === "" ? [] : text.split("\n");
  const a = lines(before), b = lines(after);
  return [`--- a/${id}`, `+++ b/${id}`, `@@ -${a.length ? 1 : 0},${a.length} +${b.length ? 1 : 0},${b.length} @@`, ...a.map(line => `-${line}`), ...b.map(line => `+${line}`)].join("\n");
}
