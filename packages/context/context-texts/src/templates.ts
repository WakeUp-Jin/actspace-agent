import type { ContextTextVariables } from "./types.js";

/** Only explicit {{name}} markers are variables; JSON, shell braces and tags remain literal. */
export function contextTemplateVariables(template: string): readonly string[] {
  return [...new Set([...template.matchAll(/\{\{([^{}\s]+)\}\}/g)].map(match => match[1]!))];
}

export type ContextTemplateVariableCheck = {
  readonly used: readonly string[];
  readonly unknown: readonly string[];
  /** Declared but unused; a warning for overrides, not a validation error. */
  readonly missing: readonly string[];
};

export function checkContextTemplateVariables(template: string, declared: readonly string[]): ContextTemplateVariableCheck {
  const used = contextTemplateVariables(template);
  const allowed = new Set(declared);
  const present = new Set(used);
  return { used, unknown: used.filter(name => !allowed.has(name)), missing: [...new Set(declared)].filter(name => !present.has(name)) };
}

/** One substitution pass: supplied text is never interpreted as a second template. Work is proportional to this template. */
export function renderContextTemplate(template: string, variables: ContextTextVariables = {}): string {
  return template.replace(/\{\{([^{}\s]+)\}\}/g, (_match, name: string) => {
    if (!Object.hasOwn(variables, name)) throw new Error(`Missing context template variable: ${name}`);
    return String(variables[name]);
  });
}
