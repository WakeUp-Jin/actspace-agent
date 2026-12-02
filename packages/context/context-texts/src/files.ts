import { createHash } from "node:crypto";
import { parseDocument } from "yaml";
import type { ParsedContextTextFile } from "./types.js";

/** Hash bytes as written: do not trim, normalize line endings, or omit Skill frontmatter. */
export function contextTextDigest(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex").slice(0, 12);
}

/** Ordinary context files only; SKILL.md retains the existing Skill frontmatter format. */
export function parseContextTextFile(source: string): ParsedContextTextFile {
  const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)([\s\S]*)$/.exec(source);
  if (!match) throw new Error("文件开头缺少头部。第一行写 ---，接着写 mode: append 或 mode: replace，再用一行 --- 结束头部。");
  // The failsafe schema preserves even all-digit (or leading-zero) SHA prefixes as strings.
  const document = parseDocument(match[1]!, { schema: "failsafe", uniqueKeys: true });
  if (document.errors.length > 0) throw new Error(`文件开头的头部格式不对：${document.errors[0]!.message}`);
  const fields: unknown = document.toJS();
  if (!fields || typeof fields !== "object" || Array.isArray(fields)) throw new Error("文件开头的头部要写成「字段: 值」的形式，例如 mode: append。");
  const header = fields as Record<string, unknown>;
  for (const key of Object.keys(header)) if (key !== "mode" && key !== "base") throw new Error(`头部里有不认识的字段 ${key}，只能写 mode 和 base。`);
  if (header.mode !== "append" && header.mode !== "replace") throw new Error("mode 只能是 append 或 replace。");
  if (header.mode === "replace" && header.base === undefined) throw new Error("mode: replace 必须带 base，值是被覆盖的默认文本的摘要。用 harness_inspect 的 context 查询（带 entry）取这个条目的 defaultDigest。");
  if (header.base !== undefined && (typeof header.base !== "string" || !/^[0-9a-f]{12}$/.test(header.base))) throw new Error("base 必须是 12 位小写十六进制，是被覆盖的默认文本的摘要。");
  return { mode: header.mode, ...(header.base === undefined ? {} : { base: header.base as string }), text: match[2]! };
}

function safeSegments(value: string): boolean {
  return value.length > 0 && !/[\\\x00-\x1f\x7f]/.test(value)
    && value.split("/").every(segment => segment.length > 0 && segment !== "." && segment !== "..");
}

/** Shared id grammar, including nested parameter paths such as `files.path`. */
export function isContextTextId(id: string): boolean {
  if (!safeSegments(id)) return false;
  const segments = id.split("/");
  switch (segments[0]) {
    case "system": return segments.length >= 2;
    case "prompt":
    case "message": return segments.length >= 2;
    case "skills": return segments.length === 2 && /^[a-z0-9][a-z0-9-]{0,63}$/.test(segments[1]!);
    case "tool": return (segments.length === 3 && segments[2] === "description")
      || (segments.length === 4 && segments[2] === "params");
    default: return false;
  }
}

function requireBundleName(bundle: string | undefined): string {
  if (!bundle || !safeSegments(bundle) || bundle.includes("/")) throw new Error("A bundle name is required for context/system.md");
  return bundle;
}

/** Bundle-relative POSIX path, including context/. Skill assets are not text entries. */
export function contextFilePathToEntryId(path: string, bundle?: string): string {
  if (!safeSegments(path) || !path.startsWith("context/")) throw new Error(`上下文文件的路径不合法：${path}。路径要以 context/ 开头，不能有 .. 或反斜杠。`);
  const relative = path.slice("context/".length);
  if (relative === "system.md") return `system/bundle/${requireBundleName(bundle)}`;
  if (relative.startsWith("system/bundle/")) throw new Error("包自己的系统提示词只能写在 context/system.md。");
  const skill = /^skills\/([^/]+)\/SKILL\.md$/.exec(relative);
  const id = skill ? `skills/${skill[1]}` : relative.endsWith(".md") ? relative.slice(0, -3) : "";
  if (!isContextTextId(id) || (!skill && id.startsWith("skills/"))) throw new Error(`路径 ${path} 对不上任何文本条目。条目路径的写法：system/…、tool/<工具名>/description.md、tool/<工具名>/params/<参数名>.md、prompt/…、message/…，Skill 是 skills/<id>/SKILL.md。`);
  return id;
}

export function contextEntryIdToFilePath(id: string, bundle?: string): string {
  if (!isContextTextId(id)) throw new Error(`Invalid context text id: ${id}`);
  if (id.startsWith("system/bundle/")) {
    if (id !== `system/bundle/${requireBundleName(bundle)}`) throw new Error("Cannot address another bundle's system text");
    return "context/system.md";
  }
  return id.startsWith("skills/") ? `context/${id}/SKILL.md` : `context/${id}.md`;
}
