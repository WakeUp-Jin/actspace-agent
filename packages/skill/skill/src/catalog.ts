export type SkillRecord = {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly path: string;
  readonly source: string;
  readonly contentDigest: string;
  readonly base?: string;
  readonly fileText?: string;
  readonly fileDigest?: string;
};

export class SkillCatalog {
  readonly #candidates: SkillRecord[] = [];
  readonly #skills = new Map<string, SkillRecord>();

  constructor(skills: readonly SkillRecord[] = []) { for (const skill of skills) this.add(skill); }

  add(skill: SkillRecord): void {
    this.#candidates.push(skill);
    if (this.#skills.has(skill.id)) return;
    this.#skills.set(skill.id, Object.freeze(skill));
  }

  all(): readonly SkillRecord[] { return Object.freeze([...this.#candidates]); }
  get(id: string): SkillRecord | undefined { return this.#skills.get(id); }
  /** A hidden alias must not reveal a lower-priority skill with the same id. */
  withoutDisabled(disabled?: readonly string[]): SkillCatalog {
    if (!disabled?.length) return this;
    const keys = new Set(disabled), hidden = new Set<string>();
    for (const skill of this.#skills.values()) {
      if (keys.has(skill.id) || keys.has(skill.name)) hidden.add(skill.id);
    }
    return hidden.size ? new SkillCatalog(this.#candidates.filter(skill => !hidden.has(skill.id))) : this;
  }
  list(): readonly SkillRecord[] { return Object.freeze([...this.#skills.values()].sort((left, right) => left.id.localeCompare(right.id))); }
  toPromptCatalog(): readonly { readonly id: string; readonly name: string; readonly description: string; readonly location: string; readonly source: string }[] {
    return Object.freeze(this.list().map(({ id, name, description, path, source }) => Object.freeze({ id, name, description, location: path, source })));
  }
}
