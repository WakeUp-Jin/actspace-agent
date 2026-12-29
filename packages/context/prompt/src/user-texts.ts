import type { ContextTextRegistration, ContextTextsService } from "@actspace/shared";
import { SkillCatalog, packageSkills, type SkillRecord } from "@actspace/skill";
import { isGlobalInstructionId, type RuntimePromptSource } from "./host-context.js";

/** Own default registrations per prompt generation; re-reading a file updates its baseline. */
export class UserContextTexts {
  readonly #defaults = new Map<string, { signature: string; remove: () => void }>();
  #cached?: { source: RuntimePromptSource; version: number; result: RuntimePromptSource };
  constructor(readonly texts: ContextTextsService) {}

  async resolve(source: RuntimePromptSource): Promise<RuntimePromptSource> {
    if (this.#cached?.source === source && this.#cached.version === this.texts.snapshot().version) return this.#cached.result;
    const remember = (result: RuntimePromptSource) => {
      this.#cached = { source, version: this.texts.snapshot().version, result };
      return result;
    };
    const next = new Set<string>();
    const register = (entry: ContextTextRegistration) => {
      next.add(entry.id);
      const signature = JSON.stringify(entry);
      const previous = this.#defaults.get(entry.id);
      if (previous?.signature === signature) return;
      const remove = this.texts.register(entry);
      previous?.remove();
      this.#defaults.set(entry.id, { signature, remove });
    };
    for (const rule of source.globalInstructions ?? source.instructions.filter(rule => isGlobalInstructionId(rule.id))) register({
      id: `system/${rule.id}`, text: rule.content, variables: [], resident: true,
      owner: { kind: "user-file", path: rule.path, exists: rule.exists ?? true },
    });
    const originals = new Map<string, SkillRecord>();
    for (const skill of (source.globalSkills ?? source.skills).all()) {
      if (skill.source.startsWith(".") || originals.has(skill.id)) continue;
      originals.set(skill.id, skill);
      if (skill.fileText === undefined) continue;
      register({ id: `skills/${skill.id}`, text: skill.fileText, variables: [], resident: true, residentText: skill.description,
        owner: skill.source.startsWith("actspace-official@") ? { kind: "builtin", pluginId: "actspace.official-skills" } : { kind: "user-file", path: skill.path, exists: true } });
    }
    for (const [id, entry] of this.#defaults) if (!next.has(id) && (!id.startsWith("skills/") || source.skillsLoaded || source.skills.list().length)) { entry.remove(); this.#defaults.delete(id); }
    const addsRule = (id: string) => this.texts.entry(`system/${id}`)?.contributions.some(item => item.active) && this.texts.get(`system/${id}`).length;
    if (!this.texts.snapshot().bundles.some(bundle => bundle.skills?.length) &&
        !this.texts.list("skills/").some(item => item.owner.kind === "builtin" && item.owner.embeddedSkill) && !(source.globalInstructions ?? []).some(rule => !source.instructions.some(item => item.id === rule.id) && addsRule(rule.id))) return remember(source);
    const packages = packageSkills(this.texts);
    const skills = new SkillCatalog(source.skills.list().filter(skill => skill.source.startsWith(".")));
    for (const skill of packages.list()) skills.add(skill);
    for (const skill of source.skills.list()) skills.add(skill);
    const instructions = [...source.instructions];
    for (const rule of source.globalInstructions ?? []) {
      if (instructions.some(item => item.id === rule.id)) continue;
      if (addsRule(rule.id)) instructions.push(rule);
    }
    return remember({ ...source, instructions, skills });
  }
  dispose(): void { for (const entry of this.#defaults.values()) entry.remove(); this.#defaults.clear(); this.#cached = undefined; }
}
