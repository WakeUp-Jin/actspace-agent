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
  if (!match) throw new Error("Context file must start with frontmatter containing mode: append or replace");
  // The failsafe schema preserves even all-digit (or leading-zero) SHA prefixes as strings.
  const document = parseDocument(match[1]!, { schema: "failsafe", uniqueKeys: true });
  if (document.errors.length > 0) throw new Error(`Invalid context frontmatter: ${document.errors[0]!.message}`);
  const fields: unknown = document.toJS();
  if (!fields || typeof fields !== "object" || Array.isArray(fields)) throw new Error("Context frontmatter must be a mapping");
  const header = fields as Record<string, unknown>;
  for (const key of Object.keys(header)) if (key !== "mode" && key !== "base") throw new Error(`Unknown context frontmatter field: ${key}`);
  if (header.mode !== "append" && header.mode !== "replace") throw new Error("Context mode must be append or replace");
  if (header.mode === "replace" && header.base === undefined) throw new Error("Context replace requires base (the default text digest)");
  if (header.base !== undefined && (typeof header.base !== "string" || !/^[0-9a-f]{12}$/.test(header.base))) throw new Error("Context base must be 12 lowercase sha256 hex characters");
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
  if (!safeSegments(path) || !path.startsWith("context/")) throw new Error(`Invalid context file path: ${path}`);
  const relative = path.slice("context/".length);
  if (relative === "system.md") return `system/bundle/${requireBundleName(bundle)}`;
  if (relative.startsWith("system/bundle/")) throw new Error("Bundle system text must use context/system.md");
  const skill = /^skills\/([^/]+)\/SKILL\.md$/.exec(relative);
  const id = skill ? `skills/${skill[1]}` : relative.endsWith(".md") ? relative.slice(0, -3) : "";
  if (!isContextTextId(id) || (!skill && id.startsWith("skills/"))) throw new Error(`Invalid context entry path: ${path}`);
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
