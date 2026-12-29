import { readFile } from "node:fs/promises";
import { UnavailableContextSelectionError } from "@actspace/context-engine";
import type { PromptContributor } from "../contributor.js";
import type { SkillCatalog } from "@actspace/skill";

export function createSkillCatalogContributor(catalog: SkillCatalog, scopeId: string): PromptContributor {
  return Object.freeze({
    id: "core/skills-catalog",
    ownerPluginId: "@actspace/core",
    scopeId,
    kind: "model-fact",
    layer: "core",
    order: 50,
    criticality: "required",
    resolve: () => ({
      value: catalog.toPromptCatalog().map(skill => ({ ...skill, digest: catalog.get(skill.id)!.contentDigest })),
      provenance: { skillDigests: catalog.list().map((skill) => ({ id: skill.id, digest: skill.contentDigest })) },
    }),
  });
}

export function createSelectedSkillContributor(catalog: SkillCatalog, scopeId: string, selectedIds?: readonly string[]): PromptContributor {
  return Object.freeze({
    id: "core/selected-skills",
    ownerPluginId: "@actspace/core",
    scopeId,
    kind: "user-message",
    layer: "agent",
    order: 0,
    criticality: "required",
    resolve: async (input) => {
      const sections = [];
      for (const id of new Set(selectedIds ?? input.selectedSkillIds)) {
        const skill = catalog.get(id);
        const label = /^[a-z0-9][a-z0-9-]{0,63}$/.test(id) ? `Skill「${id}」` : "Skill";
        if (skill === undefined) throw new UnavailableContextSelectionError(label);
        const content = skill.source.startsWith("builtin:") && skill.fileText !== undefined
          ? skill.fileText
          : await readFile(skill.path, "utf8").catch(cause => {
            throw new UnavailableContextSelectionError(label, { cause });
          });
        sections.push({ id: skill.id, source: skill.source, digest: skill.contentDigest, content: content.slice(0, 64 * 1024) });
      }
      return { value: sections.length ? sections : null };
    },
  });
}
