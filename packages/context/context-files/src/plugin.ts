import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { requireService, serviceKey, type CordisContext } from "@actspace/cordis-adapter";
import { homePath, type ContextTextBundle, type ContextTextWarning } from "@actspace/shared";
import { CONTEXT_TEXTS_SERVICE, contextFilePathToEntryId, parseContextTextFile } from "@actspace/context-texts";
import { parseSkillText } from "@actspace/skill";
import { DEFAULT_CONTEXT_FILES_CONFIG, type ContextFilesConfig } from "./index.js";

export const inject = ["context.texts", "actspace.host.session"];
const SESSION_HOST = serviceKey<{ readonly dataRoot: string }>("actspace.host.session");

export async function apply(ctx: CordisContext, config: ContextFilesConfig = DEFAULT_CONTEXT_FILES_CONFIG): Promise<void> {
  const texts = requireService(ctx, CONTEXT_TEXTS_SERVICE, "Context files");
  const host = requireService(ctx, SESSION_HOST, "Context files");
  const { bundles, warnings } = await readContextBundles(homePath(host.dataRoot, "harnessArtifacts"), config.bundles ?? []);
  const removeBundles = texts.registerBundles(bundles, { residentLimit: config.residentLimit, warnings });
  ctx.effect?.(() => removeBundles, "context-files");
}

/** Artifact files are immutable; parse once at mount time and retain diagnostics for skipped files. */
export async function readContextBundles(artifactRoot: string, configured: NonNullable<ContextFilesConfig["bundles"]>): Promise<{ bundles: ContextTextBundle[]; warnings: ContextTextWarning[] }> {
  const bundles: ContextTextBundle[] = [], warnings: ContextTextWarning[] = [];
  for (const [order, bundle] of configured.entries()) {
    const files: ContextTextBundle["files"][number][] = [], skills: NonNullable<ContextTextBundle["skills"]>[number][] = [];
    const warn = (path: string, error: unknown) => warnings.push({ code: "invalid-file", bundle: bundle.name, path, message: error instanceof Error ? error.message : String(error) });
    if (!/^[a-zA-Z0-9_-]+$/.test(bundle.artifactId) || !bundle.name || bundle.name === "." || bundle.name === ".." || /[\\/\x00-\x1f]/.test(bundle.name)) { warn("context/", "Invalid bundle name or artifact id."); continue; }
    const root = join(artifactRoot, bundle.artifactId);
    const visit = async (path: string): Promise<void> => {
      let entries;
      try { entries = await readdir(join(root, path), { withFileTypes: true }); }
      catch (error) { warn(path, error); return; }
      for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
        const relative = `${path}/${entry.name}`;
        if (entry.isSymbolicLink()) { warn(relative, "Context symlinks are not supported."); continue; }
        if (entry.isDirectory()) { await visit(relative); continue; }
        if (relative.startsWith("context/skills/") && !/^context\/skills\/[^/]+\/SKILL\.md$/.test(relative)) continue;
        try {
          const entryId = contextFilePathToEntryId(relative, bundle.name);
          const text = await readFile(join(root, relative), "utf8");
          if (entryId.startsWith("skills/")) {
            const skill = parseSkillText(text, relative, `package:${bundle.name}`);
            if (!skill || (skill.base !== undefined && !/^[0-9a-f]{12}$/.test(skill.base)) || `skills/${skill.id}` !== entryId) throw new Error("Skill id must match its context directory and have a valid description.");
            skills.push({ entryId, path: relative, text, description: skill.description, ...(skill.base ? { base: skill.base } : {}) });
          } else files.push({ entryId, path: relative, ...parseContextTextFile(text) });
        } catch (error) { warn(relative, error); }
      }
    };
    await visit("context");
    bundles.push({ name: bundle.name, root, order, files, skills });
  }
  return { bundles, warnings };
}
