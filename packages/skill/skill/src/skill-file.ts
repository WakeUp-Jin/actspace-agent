import { readdir } from "node:fs/promises";
import { join } from "node:path";

/** The settings list and runtime discovery must accept the same local files. */
function isSkillFile(name: string): boolean {
  return name === "SKILL.md" || (process.platform === "win32" && name.toLowerCase() === "skill.md");
}

/** Keep the priority of duplicate ids independent of their translated display names. */
export async function visitSkillFiles(root: string, visit: (path: string) => Promise<void>, options?: { skipUnreadable: boolean }): Promise<void> {
  let files = 0;
  async function walk(folder: string, depth: number): Promise<void> {
    if (depth > 6) return;
    let entries;
    try { entries = await readdir(folder, { withFileTypes: true }); } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (options?.skipUnreadable || code === "ENOENT" || code === "ENOTDIR") return;
      throw error;
    }
    for (const entry of entries.sort((left, right) => left.name.localeCompare(right.name))) {
      if (files >= 512) break;
      const path = join(folder, entry.name);
      if (entry.isDirectory()) await walk(path, depth + 1);
      else if (entry.isFile() && isSkillFile(entry.name)) {
        files++;
        await visit(path);
      }
    }
  }
  await walk(root, 0);
}

export function readSkillHeader(text: string, path: string, source: string) {
  const match = text.match(/^\uFEFF?---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/);
  if (match === null) return null;
  const fields = new Map<string, string>();
  for (const line of match[1].split(/\r?\n/)) {
    const separator = line.indexOf(":");
    if (separator < 1) continue;
    fields.set(line.slice(0, separator).trim(), line.slice(separator + 1).trim().replace(/^['"]|['"]$/g, ""));
  }
  const id = fields.get("id") ?? fields.get("name") ?? path.split(/[\\/]/).at(-2) ?? "skill";
  const name = fields.get("name") ?? id;
  const description = fields.get("description") ?? "";
  if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(id) || description.length === 0 || description.length > 1024) return null;
  // Older desktop builds installed this diagnostic Skill automatically. Leave user files in place.
  if (source === "actspace-home" && id === "browser-bridge" && path.split(/[\\/]/).at(-2) === id &&
      description === "Use only to diagnose or repair Browser Bridge when the standard browser_* tools report that the native host, socket, or Chrome extension is unavailable.") return null;
  return { id, name, description, body: match[2], base: fields.get("base") };
}
