import { findSecretConfigField } from "@actspace/cordis-adapter";
import { LineCounter, parseDocument, type Document } from "yaml";
import type { BundlePackage, BundlePatchOp, CustomPluginManifest, EditFailure, HarnessProfile } from "./contracts.js";

/** Either the parsed value or every problem found, each with file and line. */
export type ParseResult<T> = { ok: true; value: T } | { ok: false; failures: EditFailure[] };

type Path = readonly (string | number)[];
type Source = { readonly file: string; readonly doc: Document.Parsed; readonly lines: LineCounter };

/** Bundle names, plugin folder names and entry ids: lowercase letters, digits and single hyphens. */
export const NAME_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const PLUGIN_PATH = /^\.\/plugins\/([a-z0-9]+(?:-[a-z0-9]+)*)$/;
const NAME_RULE = "只能用小写字母、数字和连字符，例如 weather-tools";

/** `bundles/<name>/package.json`. Pass `folder` to require the name to match the folder. */
export function parseBundlePackage(text: string, file: string, folder?: string): ParseResult<BundlePackage> {
  const loaded = loadJson(text, file);
  if (!loaded.ok) return loaded;
  const { source, value } = loaded;
  const check = new Checker(source);
  if (!check.object(value, [])) return check.result<BundlePackage>(undefined);
  check.knownKeys(value, [], ["name", "version", "description", "type"]);
  const name = check.name(value.name, ["name"], "name");
  if (name !== undefined && folder !== undefined && name !== folder) check.fail(["name"], `name 是 "${name}"，和文件夹名 "${folder}" 不一致。`, `把 name 改成 "${folder}"，或者把文件夹改名成 "${name}"。`);
  const version = check.text(value.version, ["version"], "version");
  const description = check.text(value.description, ["description"], "description");
  const moduleType = value.type === "module";
  if (!moduleType) check.fail(value.type === undefined ? [] : ["type"], value.type === undefined ? "缺少 \"type\": \"module\"。" : `type 是 ${JSON.stringify(value.type)}，只能是 "module"。`, "在 package.json 里写上 \"type\": \"module\"：插件代码按 ES 模块检查和构建。");
  return check.result(name === undefined || version === undefined || description === undefined || !moduleType ? undefined : { name, version, description, type: "module" as const });
}

/** `bundles/<name>/patch.yml`: a list of insert / replace / disable / config operations. */
export function parsePatch(text: string, file: string): ParseResult<BundlePatchOp[]> {
  const loaded = loadYaml(text, file);
  if (!loaded.ok) return loaded;
  const check = new Checker(loaded.source);
  const value = loaded.value ?? [];
  if (!Array.isArray(value)) {
    check.fail([], "patch.yml 应该是一个列表，每一项是 insert、replace、disable、config 中的一种。", "参考 actspace-docs 的 composition.md 改写 patch.yml。");
    return check.result<BundlePatchOp[]>(undefined);
  }
  return check.result(check.operations(value, [], "patch"));
}

/** `bundles/<bundle>/plugins/<plugin>/manifest.json`. The id must start with `custom.<bundle>.`. */
export function parseManifest(text: string, file: string, bundle: string): ParseResult<CustomPluginManifest> {
  const loaded = loadJson(text, file);
  if (!loaded.ok) return loaded;
  const { source, value } = loaded;
  const check = new Checker(source);
  if (!check.object(value, [])) return check.result<CustomPluginManifest>(undefined);
  check.knownKeys(value, [], ["id", "title", "description", "entry", "host", "injects", "optionalInjects", "contributions", "copiedFrom"]);
  const prefix = `custom.${bundle}.`;
  let id = check.text(value.id, ["id"], "id");
  if (id !== undefined && (!id.startsWith(prefix) || !NAME_PATTERN.test(id.slice(prefix.length)))) {
    check.fail(["id"], `插件 id "${id}" 不对：要以 "${prefix}" 开头，后面的部分${NAME_RULE}。`, `把 id 改成 "${prefix}<插件名>"。`);
    id = undefined;
  }
  const title = check.text(value.title, ["title"], "title");
  const description = check.text(value.description, ["description"], "description");
  let entry: string | undefined;
  if (value.entry !== undefined) {
    entry = check.text(value.entry, ["entry"], "entry");
    if (entry !== undefined && !isEntryPath(entry)) {
      check.fail(["entry"], `entry "${entry}" 不对：要是插件文件夹里的相对路径，以 .ts 结尾，不能有 ".."，例如 "plugin.ts" 或 "src/plugin.ts"。`);
      entry = undefined;
    }
  }
  let host: CustomPluginManifest["host"] | undefined;
  if (check.object(value.host, ["host"], "host")) {
    check.knownKeys(value.host, ["host"], ["required", "optional"]);
    const required = check.strings(value.host.required, ["host", "required"], "host.required");
    const optional = check.strings(value.host.optional, ["host", "optional"], "host.optional");
    if (required && optional) host = { required, optional };
  }
  const injects = check.strings(value.injects, ["injects"], "injects");
  const optionalInjects = value.optionalInjects === undefined ? [] : check.strings(value.optionalInjects, ["optionalInjects"], "optionalInjects");
  let contributions: CustomPluginManifest["contributions"] | undefined;
  if (check.object(value.contributions, ["contributions"], "contributions")) {
    const c = value.contributions;
    check.knownKeys(c, ["contributions"], ["services", "tools", "events", "contextSources"]);
    const services = check.strings(c.services, ["contributions", "services"], "contributions.services");
    const tools = check.strings(c.tools, ["contributions", "tools"], "contributions.tools");
    const events = check.strings(c.events, ["contributions", "events"], "contributions.events");
    const contextSources = c.contextSources === undefined ? [] : check.strings(c.contextSources, ["contributions", "contextSources"], "contributions.contextSources");
    if (services && tools && events && contextSources) contributions = { services, tools, events, ...(c.contextSources === undefined ? {} : { contextSources }) };
  }
  let copiedFrom: CustomPluginManifest["copiedFrom"] | null | undefined = null;
  if (value.copiedFrom !== undefined) {
    copiedFrom = undefined;
    if (check.object(value.copiedFrom, ["copiedFrom"], "copiedFrom")) {
      check.knownKeys(value.copiedFrom, ["copiedFrom"], ["plugin", "version"]);
      const plugin = check.text(value.copiedFrom.plugin, ["copiedFrom", "plugin"], "copiedFrom.plugin");
      const version = check.text(value.copiedFrom.version, ["copiedFrom", "version"], "copiedFrom.version");
      if (plugin !== undefined && version !== undefined) copiedFrom = { plugin, version };
    }
  }
  if (id === undefined || title === undefined || description === undefined || (value.entry !== undefined && entry === undefined) || !host || !injects || !optionalInjects || !contributions || copiedFrom === undefined) return check.result<CustomPluginManifest>(undefined);
  return check.result({
    id, title, description,
    ...(entry === undefined ? {} : { entry }),
    host, injects,
    ...(value.optionalInjects === undefined ? {} : { optionalInjects }),
    contributions,
    ...(copiedFrom === null ? {} : { copiedFrom }),
  });
}

/** `harness.yml`: enabled bundles in order, then overrides. Overrides may only disable or configure. */
export function parseProfile(text: string, file: string): ParseResult<HarnessProfile> {
  const loaded = loadYaml(text, file);
  if (!loaded.ok) return loaded;
  const check = new Checker(loaded.source);
  const value = loaded.value ?? {};
  if (!check.object(value, [])) return check.result<HarnessProfile>(undefined);
  check.knownKeys(value, [], ["bundles", "overrides"]);
  const bundles = value.bundles === undefined || value.bundles === null ? [] : check.strings(value.bundles, ["bundles"], "bundles");
  if (bundles) {
    const seen = new Set<string>();
    bundles.forEach((bundle, index) => {
      if (!NAME_PATTERN.test(bundle)) check.fail(["bundles", index], `插件包名 "${bundle}" 不合法：${NAME_RULE}。`);
      else if (seen.has(bundle)) check.fail(["bundles", index], `插件包 "${bundle}" 在 bundles 里出现了两次。`, "删掉重复的那一行。");
      seen.add(bundle);
    });
  }
  let overrides: BundlePatchOp[] | undefined = [];
  if (value.overrides !== undefined && value.overrides !== null) {
    if (Array.isArray(value.overrides)) overrides = check.operations(value.overrides, ["overrides"], "profile");
    else { check.fail(["overrides"], "overrides 应该是一个列表。"); overrides = undefined; }
  }
  return check.result(bundles && overrides ? { bundles, overrides } : undefined);
}

class Checker {
  readonly failures: EditFailure[] = [];
  constructor(private readonly source: Source) {}

  result<T>(value: T | undefined): ParseResult<T> {
    if (this.failures.length > 0 || value === undefined) {
      if (this.failures.length === 0) this.fail([], "文件内容不完整。");
      return { ok: false, failures: this.failures };
    }
    return { ok: true, value };
  }

  fail(path: Path, message: string, nextStep?: string): void {
    this.failures.push(failureAt(this.source, path, message, nextStep));
  }

  object(value: unknown, path: Path, label?: string): value is Record<string, unknown> {
    if (isRecord(value)) return true;
    this.fail(path, label ? `${label} 应该是一个对象。` : "文件顶层应该是一个对象。");
    return false;
  }

  knownKeys(value: Record<string, unknown>, path: Path, keys: readonly string[]): void {
    for (const key of Object.keys(value)) if (!keys.includes(key)) this.fail([...path, key], `不认识的字段 "${key}"。可以用的字段：${keys.join("、")}。`, `删掉 "${key}"，或者改成可以用的字段。`);
  }

  text(value: unknown, path: Path, label: string): string | undefined {
    if (typeof value === "string" && value.trim() !== "") return value;
    this.fail(path, value === undefined ? `缺少 ${label}。` : `${label} 应该是一个非空字符串。`);
    return undefined;
  }

  name(value: unknown, path: Path, label: string): string | undefined {
    const text = this.text(value, path, label);
    if (text === undefined) return undefined;
    if (NAME_PATTERN.test(text)) return text;
    this.fail(path, `${label} "${text}" 不合法：${NAME_RULE}。`);
    return undefined;
  }

  strings(value: unknown, path: Path, label: string): string[] | undefined {
    if (!Array.isArray(value)) { this.fail(path, value === undefined ? `缺少 ${label}（没有就写 []）。` : `${label} 应该是字符串列表。`); return undefined; }
    let ok = true;
    value.forEach((item, index) => { if (typeof item !== "string" || item.trim() === "") { this.fail([...path, index], `${label} 的第 ${index + 1} 项应该是非空字符串。`); ok = false; } });
    return ok ? (value as string[]) : undefined;
  }

  operations(list: readonly unknown[], path: Path, where: "patch" | "profile"): BundlePatchOp[] | undefined {
    const ops: BundlePatchOp[] = [];
    let ok = true;
    list.forEach((item, index) => {
      const op = this.operation(item, [...path, index], where);
      if (op) ops.push(op); else ok = false;
    });
    return ok ? ops : undefined;
  }

  private operation(item: unknown, path: Path, where: "patch" | "profile"): BundlePatchOp | undefined {
    const kinds = ["insert", "replace", "disable", "config"];
    if (!isRecord(item) || Object.keys(item).length !== 1 || !kinds.includes(Object.keys(item)[0]!)) {
      this.fail(path, `每一项只能有一个键，是 ${kinds.join("、")} 中的一种。`, "参考 actspace-docs 的 composition.md 改写这一项。");
      return undefined;
    }
    const [kind, body] = Object.entries(item)[0]!;
    const at = [...path, kind];
    if (where === "profile" && (kind === "insert" || kind === "replace")) {
      this.fail(at, `harness.yml 的 overrides 里不能写 ${kind}，它只能写在插件包的 patch.yml 里。`, `把这一项挪进对应插件包的 patch.yml。`);
      return undefined;
    }
    if (kind === "disable") {
      const target = this.text(body, at, "disable 的目标");
      return target === undefined ? undefined : { disable: target };
    }
    if (!this.object(body, at, kind)) return undefined;
    if (kind === "insert") {
      this.knownKeys(body, at, ["id", "plugin"]);
      const id = this.name(body.id, [...at, "id"], "insert.id");
      const plugin = this.pluginPath(body.plugin, [...at, "plugin"]);
      return id === undefined || plugin === undefined ? undefined : { insert: { id, plugin } };
    }
    if (kind === "replace") {
      this.knownKeys(body, at, ["target", "plugin"]);
      const target = this.text(body.target, [...at, "target"], "replace.target");
      const plugin = this.pluginPath(body.plugin, [...at, "plugin"]);
      return target === undefined || plugin === undefined ? undefined : { replace: { target, plugin } };
    }
    this.knownKeys(body, at, ["target", "config"]);
    const target = this.text(body.target, [...at, "target"], "config.target");
    if (!this.object(body.config, [...at, "config"], "config.config")) return undefined;
    const secret = findSecretConfigField(body.config);
    if (secret) {
      this.fail([...at, "config", ...secret], `配置里不能放密钥：字段 "${String(secret[secret.length - 1])}"。`, "删掉这个字段。这一版自写插件没有凭据存储，密钥不能写进配置。");
      return undefined;
    }
    return target === undefined ? undefined : { config: { target, config: body.config } };
  }

  private pluginPath(value: unknown, path: Path): string | undefined {
    const text = this.text(value, path, "plugin");
    if (text === undefined) return undefined;
    if (PLUGIN_PATH.test(text)) return text;
    this.fail(path, `plugin 路径 "${text}" 不对：应该是 "./plugins/<插件文件夹>"，文件夹名${NAME_RULE}。`);
    return undefined;
  }
}

function loadYaml(text: string, file: string): { ok: true; source: Source; value: unknown } | { ok: false; failures: EditFailure[] } {
  const source = parseSource(text, file);
  if (source.doc.errors.length > 0) return { ok: false, failures: source.doc.errors.map((error) => syntaxFailure(file, error.message, error.linePos?.[0])) };
  return { ok: true, source, value: source.doc.toJS() as unknown };
}

function loadJson(text: string, file: string): { ok: true; source: Source; value: unknown } | { ok: false; failures: EditFailure[] } {
  const source = parseSource(text, file);
  try {
    return { ok: true, source, value: JSON.parse(text) as unknown };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { ok: false, failures: [syntaxFailure(file, `不是合法的 JSON：${message}`, jsonErrorPosition(message, text, source.lines) ?? source.doc.errors[0]?.linePos?.[0])] };
  }
}

function parseSource(text: string, file: string): Source {
  const lines = new LineCounter();
  const doc = parseDocument(text, { lineCounter: lines, prettyErrors: true, uniqueKeys: true });
  return { file, doc, lines };
}

function failureAt(source: Source, path: Path, message: string, nextStep?: string): EditFailure {
  const position = positionOf(source, path);
  return {
    stage: "check",
    file: source.file,
    ...(position ? { line: position.line, column: position.col } : {}),
    message,
    nextStep: nextStep ?? (position ? `改正 ${source.file} 第 ${position.line} 行后再提交。` : `改正 ${source.file} 后再提交。`),
  };
}

function syntaxFailure(file: string, message: string, position: { line: number; col: number } | undefined): EditFailure {
  return {
    stage: "check",
    file,
    ...(position ? { line: position.line, column: position.col } : {}),
    message,
    nextStep: position ? `改正 ${file} 第 ${position.line} 行的语法错误后再提交。` : `改正 ${file} 的语法错误后再提交。`,
  };
}

/** Line and column of the node at `path`; falls back to the nearest ancestor that exists. */
function positionOf(source: Source, path: Path): { line: number; col: number } | undefined {
  for (let length = path.length; length >= 0; length -= 1) {
    const node = length === 0 ? source.doc.contents : source.doc.getIn(path.slice(0, length), true);
    const range = (node as { range?: [number, number, number] } | null | undefined)?.range;
    if (range) {
      // For a missing key, point at its parent; for a present key, point at the key itself when we can.
      const keyOffset = length === path.length && length > 0 ? keyStart(source, path) : undefined;
      return source.lines.linePos(keyOffset ?? range[0]);
    }
  }
  return source.doc.contents ? undefined : { line: 1, col: 1 };
}

function keyStart(source: Source, path: Path): number | undefined {
  const parent = path.length === 1 ? source.doc.contents : source.doc.getIn(path.slice(0, -1), true);
  const items = (parent as { items?: { key?: { value?: unknown; range?: [number, number, number] } }[] } | null | undefined)?.items;
  const last = path[path.length - 1];
  if (typeof last !== "string" || !items) return undefined;
  return items.find((pair) => pair.key?.value === last)?.key?.range?.[0];
}

function jsonErrorPosition(message: string, text: string, lines: LineCounter): { line: number; col: number } | undefined {
  const lineColumn = /line (\d+) column (\d+)/.exec(message);
  if (lineColumn) return { line: Number(lineColumn[1]), col: Number(lineColumn[2]) };
  const offset = /position (\d+)/.exec(message);
  if (offset) return lines.linePos(Number(offset[1]));
  const scanned = jsonErrorOffset(text);
  return scanned === undefined ? undefined : lines.linePos(scanned);
}

/** Offset of the first JSON syntax error, for engines whose `JSON.parse` message has no position. */
function jsonErrorOffset(text: string): number | undefined {
  let i = 0;
  const space = () => { while (i < text.length && " \t\r\n".includes(text[i]!)) i += 1; };
  const fail = (): never => { throw i; };
  const literal = (word: string) => { if (text.startsWith(word, i)) i += word.length; else fail(); };
  const string = () => {
    i += 1;
    while (i < text.length && text[i] !== '"') { if (text[i] === "\\") i += 1; else if (text.charCodeAt(i) < 0x20) fail(); i += 1; }
    if (i >= text.length) fail();
    i += 1;
  };
  const value = (): void => {
    space();
    const c = text[i];
    if (c === "{") {
      i += 1; space();
      if (text[i] === "}") { i += 1; return; }
      for (;;) { space(); if (text[i] !== '"') fail(); string(); space(); if (text[i] !== ":") fail(); i += 1; value(); space(); if (text[i] === ",") { i += 1; continue; } if (text[i] === "}") { i += 1; return; } fail(); }
    }
    if (c === "[") {
      i += 1; space();
      if (text[i] === "]") { i += 1; return; }
      for (;;) { value(); space(); if (text[i] === ",") { i += 1; continue; } if (text[i] === "]") { i += 1; return; } fail(); }
    }
    if (c === '"') return string();
    if (c === "t") return literal("true");
    if (c === "f") return literal("false");
    if (c === "n") return literal("null");
    const number = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/.exec(text.slice(i));
    if (!number) fail();
    i += number![0].length;
  };
  try {
    value(); space();
    return i < text.length ? i : undefined;
  } catch (offset) {
    return typeof offset === "number" ? Math.min(offset, Math.max(0, text.length - 1)) : undefined;
  }
}

/** Relative `.ts` path inside the plugin folder: no leading slash, no `.`/`..` segments, no backslashes. */
export function isEntryPath(value: string): boolean {
  return /\.ts$/.test(value) && !value.includes("\\") && !value.startsWith("/") && value.split("/").every((part) => part !== "" && part !== "." && part !== "..");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
