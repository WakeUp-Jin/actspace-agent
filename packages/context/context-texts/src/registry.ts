import {
  DEFAULT_CONTEXT_RESIDENT_LIMIT, type ContextTextBundle, type ContextTextEntryDetail, type ContextTextRegistration,
  type ContextTextsOptions, type ContextTextsService, type ContextTextsView, type ContextTextContribution, type ContextTextWarning,
} from "./types.js";
import { contextTextDigest, isContextTextId } from "./files.js";
import { checkContextTemplateVariables, renderContextTemplate } from "./templates.js";

type Batch = { readonly bundles: readonly ContextTextBundle[]; readonly options: ContextTextsOptions };

/** Registration changes are cold paths; reads never scan other entries or any Session history. */
export class ContextTextRegistry implements ContextTextsService {
  readonly #registrations = new Map<string, Map<symbol, ContextTextRegistration>>();
  readonly #batches = new Map<symbol, Batch>();
  readonly #listeners = new Set<() => void>();
  #version = 0;
  #view: ContextTextsView = defaultView([], [], {}, 0);

  register(input: ContextTextRegistration): () => void {
    if (!isContextTextId(input.id)) throw new Error(`Invalid context text id: ${input.id}`);
    const entry = copy(input);
    const registrations = this.#registrations.get(entry.id) ?? new Map();
    const token = Symbol(entry.id);
    registrations.set(token, entry);
    this.#registrations.set(entry.id, registrations);
    this.#refresh();
    return () => {
      if (!registrations.delete(token)) return;
      if (registrations.size === 0) this.#registrations.delete(entry.id);
      this.#refresh();
    };
  }

  get: ContextTextsView["get"] = (id, variables) => this.#view.get(id, variables);
  list: ContextTextsView["list"] = prefix => this.#view.list(prefix);
  entry: ContextTextsView["entry"] = id => this.#view.entry(id);
  snapshot: ContextTextsView["snapshot"] = () => this.#view.snapshot();

  registerBundles(bundles: readonly ContextTextBundle[], options: ContextTextsOptions = {}): () => void {
    checkLimit(options);
    const token = Symbol("context-bundles");
    this.#batches.set(token, copy({ bundles, options }));
    this.#refresh();
    return () => { if (this.#batches.delete(token)) this.#refresh(); };
  }

  preview(bundles: readonly ContextTextBundle[], options: ContextTextsOptions = {}): ContextTextsView {
    checkLimit(options);
    return defaultView(this.#defaults(), copy(bundles), copy({ residentLimit: this.snapshot().resident.limit, ...options }), this.#version);
  }

  subscribe(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => { this.#listeners.delete(listener); };
  }

  #defaults(): ContextTextRegistration[] {
    return [...this.#registrations.values()].map(registrations => [...registrations.values()].at(-1)!);
  }

  #refresh(): void {
    const batch = [...this.#batches.values()].at(-1);
    const next = defaultView(this.#defaults(), batch?.bundles ?? [], batch?.options ?? {}, this.#version);
    const signature = (view: ContextTextsView) => JSON.stringify({ ...view.snapshot(), entries: view.list().map(entry => view.entry(entry.id)), version: 0 });
    if (signature(next) === signature(this.#view)) return;
    this.#view = defaultView(this.#defaults(), batch?.bundles ?? [], batch?.options ?? {}, ++this.#version);
    for (const listener of this.#listeners) {
      try { listener(); } catch { /* A subscriber cannot break the registry's lifecycle. */ }
    }
  }
}

/** The same cold-path builder serves live state and submit previews. */
function defaultView(defaults: readonly ContextTextRegistration[], bundles: readonly ContextTextBundle[], options: ContextTextsOptions, version: number): ContextTextsView {
  const ordered = [...bundles].sort((a, b) => a.order - b.order);
  const registrations = new Map(defaults.map(entry => [entry.id, entry]));
  const contributions = new Map<string, ContextTextContribution[]>();
  const warnings: ContextTextWarning[] = [...(options.warnings ?? [])];
  const add = (id: string, contribution: ContextTextContribution, skillDescription?: string) => {
    let entry = registrations.get(id);
    const ownSystem = id === `system/bundle/${contribution.bundle}`;
    const skill = skillDescription !== undefined;
    if (!entry && skill && contribution.base !== undefined) {
      warnings.push({ code: "missing-entry", message: `要覆盖的 Skill ${id} 现在不存在，这个覆盖已跳过。覆盖带 base；如果是要新增 Skill，去掉 base，否则检查 id。`, entryId: id, bundle: contribution.bundle, path: contribution.path });
      return;
    }
    if (!entry && (ownSystem || skill)) {
      entry = { id, text: "", variables: [], resident: true, owner: { kind: "bundle", bundle: contribution.bundle }, ...(skill ? { residentText: "" } : {}) };
      registrations.set(id, entry);
    }
    const warn = (code: ContextTextWarning["code"], message: string) => warnings.push({ code, message, entryId: id, bundle: contribution.bundle, path: contribution.path });
    if (!entry) { warn("missing-entry", `文本条目 ${id} 不存在，这个文件已跳过。条目可能被停用或改名，用 harness_inspect 的 context 查询确认现有的 id。`); return; }
    let active = true;
    const replace = contribution.mode === "replace" || contribution.mode === "skill-replace";
    const previous = contributions.get(id) ?? [];
    if (ownSystem && contribution.mode !== "append") { warn("invalid-file", "context/system.md 只能 append，这个文件已忽略。要改现有的系统提示段，覆盖那一段（context/system/<段 id>.md）。"); active = false; }
    if (replace && previous.some(item => item.active && (item.mode === "replace" || item.mode === "skill-replace" || item.mode === "skill-add"))) {
      warn("replace-conflict", `${id} 已被包 ${previous.find(item => item.active && item.mode !== "append")!.bundle} 覆盖，一个条目只能被一个包覆盖，这个包的覆盖没有生效。`); active = false;
    }
    if (replace && entry.owner.kind === "user-file" && (!entry.owner.exists || contribution.base !== contextTextDigest(entry.text))) {
      warn("user-content-changed", `${id} 是用户自己的文件，它的内容已经变了或者文件不存在，基于旧内容的覆盖已停用，追加仍然有效。需要覆盖的话，读一遍现在的内容，更新覆盖和 base。`); active = false;
    } else if (replace && entry.owner.kind !== "bundle" && contribution.base !== contextTextDigest(entry.text)) warn("stale-base", `${id} 的覆盖基于旧版默认文本：默认文本在这之后变过，覆盖仍然生效。读一遍新的默认文本，更新覆盖的内容和 base，或者删掉这个覆盖。`);
    if (!skill) {
      const check = checkContextTemplateVariables(contribution.text, entry.variables);
      if (check.unknown.length) { warn("unknown-variable", `用了这个条目没有声明的变量：${check.unknown.join("、")}；可用的变量：${entry.variables.join("、") || "无"}。这个文件没有生效，删掉或改正变量名。`); active = false; }
      if (replace && check.missing.length) warn("missing-variable", `覆盖的文本里没有用到默认文本的变量：${check.missing.join("、")}。不是有意去掉的话，把它们加回去。`);
      if (replace && id.startsWith("tool/") && !contribution.text.trim()) { warn("invalid-file", "工具说明和参数说明不能为空，这个文件没有生效。只有系统提示段可以覆盖成空。"); active = false; }
    }
    previous.push({ ...contribution, active });
    contributions.set(id, previous);
    if (skill && active) skillUsage.set(id, skillDescription!);
  };
  const skillUsage = new Map<string, string>();
  for (const bundle of ordered) {
    for (const file of bundle.files) add(file.entryId, { bundle: bundle.name, mode: file.mode, path: file.path, text: file.text, ...(file.base === undefined ? {} : { base: file.base }), active: true });
    for (const skill of bundle.skills ?? []) add(skill.entryId, { bundle: bundle.name, mode: registrations.has(skill.entryId) ? "skill-replace" : "skill-add", path: skill.path, text: skill.text, ...(skill.base === undefined ? {} : { base: skill.base }), active: true }, skill.description);
  }
  const details = new Map<string, ContextTextEntryDetail>();
  let used = 0;
  for (const entry of [...registrations.values()].sort((a, b) => a.id.localeCompare(b.id))) {
    const items = contributions.get(entry.id) ?? [];
    const replacement = items.find(item => item.active && item.mode !== "append");
    const appends = items.filter(item => item.active && item.mode === "append");
    const base = replacement?.text ?? entry.text;
    const finalText = [base, ...appends.map(item => item.text)].filter(text => text.length > 0).join("\n\n");
    const residentDelta = !entry.resident ? 0 : entry.id.startsWith("skills/") ? (skillUsage.get(entry.id)?.length ?? 0)
      : (replacement ? replacement.text.length - entry.text.length : 0) + appends.reduce((sum, item) => sum + item.text.length, 0);
    used += residentDelta;
    details.set(entry.id, immutable({
      id: entry.id, owner: entry.owner, resident: entry.resident, defaultLength: entry.text.length, residentDelta,
      appendedBy: appends.map(item => item.bundle), ...(replacement && replacement.mode !== "skill-add" ? { replacedBy: replacement.bundle } : {}),
      warnings: warnings.filter(warning => warning.entryId === entry.id), defaultText: entry.text,
      ...(entry.owner.kind === "bundle" ? {} : { defaultDigest: contextTextDigest(entry.text) }), variables: entry.variables,
      finalText, contributions: items,
    }));
  }
  const limit = options.residentLimit ?? DEFAULT_CONTEXT_RESIDENT_LIMIT;
  if (used > limit) warnings.push({ code: "resident-limit", message: `常驻文本已用 ${used} 字符，超过上限 ${limit} 字符。把只在某些任务里有用的内容改写成 Skill，或者把已有的常驻文本改短。` });
  const entries = Object.freeze([...details.values()].map(({ defaultText: _default, defaultDigest: _digest, variables: _vars, finalText: _final, contributions: _contributions, ...summary }) => Object.freeze(summary)));
  const snapshot = immutable({ version, entries, bundles, resident: { used, limit }, warnings });
  return Object.freeze<ContextTextsView>({
    get: (id, variables) => {
      const entry = details.get(id);
      if (!entry) throw new Error(`Unknown context text: ${id}`);
      return entry.variables.length === 0 ? entry.finalText : renderContextTemplate(entry.finalText, variables);
    },
    list: prefix => prefix === undefined ? entries : Object.freeze(entries.filter(entry => entry.id.startsWith(prefix))),
    entry: id => details.get(id),
    snapshot: () => snapshot,
  });
}

function checkLimit(options: ContextTextsOptions): void {
  if (options.residentLimit !== undefined && (!Number.isSafeInteger(options.residentLimit) || options.residentLimit < 0)) throw new Error("Context resident limit must be a non-negative integer");
}

/** Copy once at the registration boundary; thereafter views share immutable values. */
// perf-allow: copy only when registering defaults/bundles or explicitly previewing; synchronous reads reuse the frozen view.
function copy<T>(value: T): T { return immutable(structuredClone(value)); }
function immutable<T>(value: T): T {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    for (const item of Object.values(value)) immutable(item);
    Object.freeze(value);
  }
  return value;
}
