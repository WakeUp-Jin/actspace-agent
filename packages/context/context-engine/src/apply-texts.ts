import type { ContextTextModification, ContextTextsView } from "@actspace/shared";
import type { RuntimeJsonValue } from "@actspace/shared/runtime-v2";
import type { Context, SystemSection } from "./types.js";

/** Work is proportional to current sections, Skill catalogs and tool schemas, independent of Session history. */
export function applyContextTexts(context: Context, texts?: ContextTextsView): Context {
  if (!texts) return context;
  const sections: SystemSection[] = [];
  for (const section of context.content.system.sections) {
    if (!section.entry) {
      const provenance = section.owner === "actspace.context-skills" ? skillProvenance(section.content, section.provenance, texts) : section.provenance;
      sections.push(provenance === section.provenance ? section : { ...section, provenance });
      continue;
    }
    const text = texts.get(section.entry.id, section.entry.variables);
    if (!text.length) continue;
    const original = section.content;
    const content = original && typeof original === "object" && !Array.isArray(original) && typeof record(original).content === "string"
      ? { ...original, content: text } : wrapSection(original, text);
    const detail = texts.entry(section.entry.id)!;
    const modifications = detail.contributions.filter(item => item.active).map(item => ({ bundle: item.bundle, mode: item.mode }));
    const provenance = modifications.length ? { ...record(section.provenance), contextTexts: modifications } : section.provenance;
    sections.push({ ...section, content, ...(provenance === undefined ? {} : { provenance }) });
  }
  let order = Math.max(5999, ...sections.map(section => section.order)) + 1;
  for (const bundle of [...texts.snapshot().bundles].sort((a, b) => a.order - b.order)) {
    const id = `system/bundle/${bundle.name}`;
    // A local Worker can already have a newer committed instruction than its loaded bundle.
    if (id === "system/bundle/agent-context" && sections.some(section => section.id === id && section.owner === "actspace.space-tools")) continue;
    const detail = texts.entry(id);
    if (!detail?.finalText) continue;
    sections.push({ id, owner: "actspace.context-system", order: order++, content: texts.get(id), provenance: { contextTexts: [{ bundle: bundle.name, mode: "append" }] } });
  }
  const tools = context.content.tools.map(tool => {
    const id = `tool/${tool.name}/description`;
    const modifications = activeModifications(texts, id);
    const inputSchema = rewriteSchema(record(tool.inputSchema), `tool/${tool.name}/params`, texts, modifications) as RuntimeJsonValue;
    const unique = uniqueModifications(modifications);
    return { ...tool,
      // A completed Step can still hold a definition whose plugin has unloaded.
      description: texts.entry(id) ? texts.get(id) : tool.description, inputSchema,
      ...(unique.length ? { provenance: { ...record(tool.provenance), contextTexts: unique } } : {}),
    };
  });
  const modelFactSources = context.content.system.modelFactSources?.map((source, index) => {
    const provenance = source.owner === "actspace.context-skills" ? skillProvenance(context.content.system.modelFacts[index], source.provenance, texts) : source.provenance;
    return provenance === source.provenance ? source : { ...source, provenance };
  });
  return { ...context, content: { ...context.content, system: { ...context.content.system, sections, ...(modelFactSources ? { modelFactSources } : {}) }, tools } };
}

function activeModifications(texts: ContextTextsView, id: string): ContextTextModification[] {
  return texts.entry(id)?.contributions.filter(item => item.active).map(item => ({ bundle: item.bundle, mode: item.mode })) ?? [];
}
function uniqueModifications(items: readonly ContextTextModification[]): ContextTextModification[] {
  return [...new Map(items.map(item => [`${item.bundle}/${item.mode}`, item])).values()];
}

/** Skill content stays byte-identical; per-Skill provenance belongs to the section/fact source. */
function skillProvenance(content: RuntimeJsonValue | undefined, provenance: RuntimeJsonValue | undefined, texts: ContextTextsView): RuntimeJsonValue | undefined {
  if (!Array.isArray(content)) return provenance;
  const contextTextsBySkill: Record<string, ContextTextModification[]> = {};
  for (const value of content) {
    const skill = record(value);
    if (typeof skill.id !== "string") continue;
    const modifications = activeModifications(texts, `skills/${skill.id}`).filter(item => skill.source === `package:${item.bundle}` && (item.mode === "skill-add" || item.mode === "skill-replace"));
    if (modifications.length) contextTextsBySkill[skill.id] = modifications;
  }
  const contextTexts = uniqueModifications(Object.values(contextTextsBySkill).flat());
  return contextTexts.length ? { ...record(provenance), contextTexts, contextTextsBySkill } : provenance;
}

function record(value: RuntimeJsonValue | undefined): Record<string, RuntimeJsonValue> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, RuntimeJsonValue> : {};
}

/** Structural tags remain code-owned. Only their body is a registry entry. */
function wrapSection(original: RuntimeJsonValue, text: string): RuntimeJsonValue {
  if (typeof original !== "string") return text;
  const match = /^(<[^>]+>\n)[\s\S]*(\n<\/[^>]+>)$/.exec(original);
  return match ? `${match[1]}${text}${match[2]}` : text;
}

function rewriteSchema(schema: Readonly<Record<string, unknown>>, prefix: string, texts: ContextTextsView, modifications: ContextTextModification[], path = ""): Record<string, unknown> {
  const result = { ...schema };
  if (path && typeof schema.description === "string" && texts.entry(`${prefix}/${path}`)) {
    result.description = texts.get(`${prefix}/${path}`);
    modifications.push(...activeModifications(texts, `${prefix}/${path}`));
  }
  const properties = schema.properties;
  if (properties && typeof properties === "object" && !Array.isArray(properties)) result.properties = Object.fromEntries(Object.entries(properties).map(([name, value]) => [name,
    value && typeof value === "object" && !Array.isArray(value) ? rewriteSchema(value as Record<string, unknown>, prefix, texts, modifications, path ? `${path}.${name}` : name) : value]));
  if (schema.items && typeof schema.items === "object" && !Array.isArray(schema.items)) result.items = rewriteSchema(schema.items as Record<string, unknown>, prefix, texts, modifications, path);
  return result;
}
