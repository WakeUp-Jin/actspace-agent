import { officialSkillsRoot, OFFICIAL_SKILLS_VERSION } from "@actspace/official-skills";
import { homePath } from "@actspace/shared";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { SkillCatalog, type SkillRecord } from "./catalog.js";
import { readSkillHeader, visitSkillFiles } from "./skill-file.js";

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
  for (const { root, source } of scanRoots) {
    await visitSkillFiles(root, async path => {
      const skill = await parseSkill(path, source);
      if (skill !== null) catalog.add(skill);
    });
  }
  return catalog.withoutDisabled(options.disabled);
}

export async function parseSkill(path: string, source: string): Promise<SkillRecord | null> {
  return parseSkillText(await readFile(path, "utf8"), path, source);
}

export function parseSkillText(text: string, path: string, source: string): SkillRecord | null {
  const header = readSkillHeader(text, path, source);
  if (!header) return null;
  const { id, name, description, body, base } = header;
  return Object.freeze({
    id, name, description, path, source,
    contentDigest: createHash("sha256").update(body).digest("hex"),
    fileText: text, fileDigest: createHash("sha256").update(text).digest("hex").slice(0, 12),
    ...(base === undefined ? {} : { base }),
  });
}
