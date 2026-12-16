import { officialSkillsRoot, OFFICIAL_SKILLS_VERSION } from "@actspace/official-skills";
import { homePath } from "@actspace/shared";
import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { SkillCatalog, type SkillRecord } from "./catalog.js";
import { isSkillFile, readSkillHeader } from "./skill-file.js";

/** Source id of `<dataRoot>/skills`: the user's own Skills and the ones installed from Settings. */
export const ACTSPACE_HOME_SKILL_SOURCE = "actspace-home";

export const DEFAULT_SKILL_ROOTS = Object.freeze([".actspace/skills", ".agents/skills", ".claude/skills"]);

export type SkillDiscoveryOptions = {
  readonly workspaceRoot: string;
  readonly dataRoot?: string;
  readonly homeDir?: string;
  readonly roots?: readonly string[];
  readonly officialRoot?: string | false;
  readonly disabled?: readonly string[];
};

export async function discoverSkills(input: string | SkillDiscoveryOptions, roots: readonly string[] = DEFAULT_SKILL_ROOTS): Promise<SkillCatalog> {
  const catalog = new SkillCatalog();
  const options = typeof input === "string" ? { workspaceRoot: input, roots } : input;
  const scanRoots = (options.roots ?? DEFAULT_SKILL_ROOTS).map((source) => ({ root: resolve(options.workspaceRoot, source), source }));
  if (options.dataRoot !== undefined) {
    scanRoots.push({ root: resolve(homePath(options.dataRoot, "skills")), source: ACTSPACE_HOME_SKILL_SOURCE });
  }
  if (options.homeDir !== undefined) {
    scanRoots.push({ root: resolve(options.homeDir, ".agents/skills"), source: "agents-user" });
    scanRoots.push({ root: resolve(options.homeDir, ".claude/skills"), source: "claude-user" });
  }
  if (options.officialRoot !== false) scanRoots.push({ root: options.officialRoot ?? officialSkillsRoot, source: `actspace-official@${OFFICIAL_SKILLS_VERSION}` });
  for (const { root, source } of scanRoots) await scanRoot(root, source, catalog, 0, { files: 0 });
  const disabledIds = new Set(catalog.list().filter(skill => options.disabled?.includes(skill.id) || options.disabled?.includes(skill.name)).map(skill => skill.id));
  return new SkillCatalog(catalog.all().filter(skill => !disabledIds.has(skill.id)));
}

async function scanRoot(root: string, source: string, catalog: SkillCatalog, depth: number, state: { files: number }): Promise<void> {
  if (depth > 6 || state.files >= 512) return;
  let entries;
  try { entries = await readdir(root, { withFileTypes: true }); } catch (error) {
    if (error && typeof error === "object" && "code" in error && (error.code === "ENOENT" || error.code === "ENOTDIR")) return;
    throw error;
  }
  for (const entry of entries.sort((left, right) => left.name.localeCompare(right.name))) {
    const fullPath = join(root, entry.name);
    if (entry.isDirectory()) { await scanRoot(fullPath, source, catalog, depth + 1, state); continue; }
    if (!entry.isFile() || !isSkillFile(entry.name)) continue;
    state.files += 1;
    const skill = await parseSkill(fullPath, source);
    if (skill !== null) catalog.add(skill);
  }
}

export async function parseSkill(path: string, source: string): Promise<SkillRecord | null> {
  return parseSkillText(await readFile(path, "utf8"), path, source);
}

export function parseSkillText(text: string, path: string, source: string): SkillRecord | null {
  const header = readSkillHeader(text, path);
  if (!header) return null;
  const { id, name, description, body, base } = header;
  return Object.freeze({
    id, name, description, path, source,
    contentDigest: createHash("sha256").update(body).digest("hex"),
    fileText: text, fileDigest: createHash("sha256").update(text).digest("hex").slice(0, 12),
    ...(base === undefined ? {} : { base }),
  });
}
