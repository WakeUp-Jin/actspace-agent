import { createHash } from "node:crypto";
import type { ContextTextBundle, ContextTextEntryDetail, ContextTextRegistration, ContextTextsService } from "@actspace/shared";

/** Recording registry, deliberately does not implement bundle merging. */
export function fakeContextTexts(): ContextTextsService {
  const defaults = new Map<string, ContextTextRegistration>();
  const view = (bundles: readonly ContextTextBundle[] = []) => {
    const entries = (): ContextTextEntryDetail[] => [...defaults.values()].map(entry => ({ id: entry.id, owner: entry.owner, resident: entry.resident, defaultLength: entry.text.length, defaultText: entry.text, defaultDigest: createHash("sha256").update(entry.text).digest("hex").slice(0, 12), finalText: entry.text, variables: entry.variables, residentDelta: 0, appendedBy: [], warnings: [], contributions: [] })).concat(bundles.flatMap(bundle => bundle.files.map(file => ({ id: file.entryId, owner: { kind: "builtin" as const, pluginId: "fixture" }, resident: true, defaultLength: 0, defaultText: "", defaultDigest: "000000000000", finalText: "preview supplied final text", variables: [], residentDelta: 0, appendedBy: [bundle.name], warnings: [], contributions: [{ bundle: bundle.name, mode: file.mode, path: file.path, text: file.text, active: true }] }))));
    return { list: (prefix?: string) => entries().filter(entry => !prefix || entry.id.startsWith(prefix)), entry: (id: string) => entries().find(entry => entry.id === id), get: (id: string, variables: Readonly<Record<string, string | number | boolean>> = {}) => {
      const entry = defaults.get(id); if (!entry) throw new Error(`Unknown test text ${id}`);
      return entry.text.replace(/\{\{([^{}]+)\}\}/g, (_match, name: string) => String(variables[name]));
    }, snapshot: () => ({ version: 1, entries: entries(), bundles, resident: { used: 0, limit: 8000 }, warnings: [] }) };
  };
  return { ...view(), preview: bundles => view(bundles), register: entry => { defaults.set(entry.id, entry); return () => { defaults.delete(entry.id); }; }, registerBundles: () => () => {}, subscribe: () => () => {} };
}
