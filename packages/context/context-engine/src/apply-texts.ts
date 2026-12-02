import type { ContextTextsView } from "@actspace/shared";
import type { RuntimeJsonValue } from "@actspace/shared/runtime-v2";
import type { Context, SystemSection } from "./types.js";

/** Work is proportional to current sections and tool schemas, independent of Session history. */
export function applyContextTexts(context: Context, texts?: ContextTextsView): Context {
  if (!texts) return context;
  const sections: SystemSection[] = [];
  for (const section of context.content.system.sections) {
    if (!section.entry) { sections.push(section); continue; }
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
    const detail = texts.entry(id);
    if (!detail?.finalText) continue;
    sections.push({ id, owner: "actspace.context-system", order: order++, content: texts.get(id), provenance: { contextTexts: [{ bundle: bundle.name, mode: "append" }] } });
  }
  const tools = context.content.tools.map(tool => ({ ...tool,
    // A completed Step can still hold a definition whose plugin has unloaded.
    description: texts.entry(`tool/${tool.name}/description`) ? texts.get(`tool/${tool.name}/description`) : tool.description,
    inputSchema: rewriteSchema(record(tool.inputSchema), `tool/${tool.name}/params`, texts) as RuntimeJsonValue,
  }));
  return { ...context, content: { ...context.content, system: { ...context.content.system, sections }, tools } };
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

function rewriteSchema(schema: Readonly<Record<string, unknown>>, prefix: string, texts: ContextTextsView, path = ""): Record<string, unknown> {
  const result = { ...schema };
  if (path && typeof schema.description === "string" && texts.entry(`${prefix}/${path}`)) result.description = texts.get(`${prefix}/${path}`);
  const properties = schema.properties;
  if (properties && typeof properties === "object" && !Array.isArray(properties)) result.properties = Object.fromEntries(Object.entries(properties).map(([name, value]) => [name,
    value && typeof value === "object" && !Array.isArray(value) ? rewriteSchema(value as Record<string, unknown>, prefix, texts, path ? `${path}.${name}` : name) : value]));
  if (schema.items && typeof schema.items === "object" && !Array.isArray(schema.items)) result.items = rewriteSchema(schema.items as Record<string, unknown>, prefix, texts, path);
  return result;
}
