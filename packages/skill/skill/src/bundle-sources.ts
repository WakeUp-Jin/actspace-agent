import { join } from "node:path";
import type { ContextTextsView } from "@actspace/shared";
import { SkillCatalog } from "./catalog.js";
import { parseSkillText } from "./discovery.js";

/** Read shared service data, so independently bundled plugin copies see the same active Skills. */
export function packageSkills(texts: ContextTextsView): SkillCatalog {
  const catalog = new SkillCatalog();
  for (const bundle of [...texts.snapshot().bundles].sort((a, b) => a.order - b.order)) {
    for (const item of bundle.skills ?? []) {
      if (!texts.entry(item.entryId)?.contributions.some(contribution => contribution.bundle === bundle.name && contribution.path === item.path && contribution.active && (contribution.mode === "skill-add" || contribution.mode === "skill-replace"))) continue;
      const skill = parseSkillText(item.text, join(bundle.root ?? "", item.path), `package:${bundle.name}`);
      if (skill && `skills/${skill.id}` === item.entryId) catalog.add(skill);
    }
  }
  return catalog;
}
