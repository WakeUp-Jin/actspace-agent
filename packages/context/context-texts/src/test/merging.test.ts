import { expect, it } from "vitest";
import { ContextTextRegistry } from "../registry.js";
import { contextTextDigest } from "../files.js";
import type { ContextTextBundle } from "../types.js";

function setup(user = false) {
  const texts = new ContextTextRegistry();
  texts.register({ id: "system/test", text: "original default", variables: [], resident: true, owner: user ? { kind: "user-file", path: "/AGENTS.md", exists: true } : { kind: "builtin", pluginId: "test" } });
  return texts;
}
const bundle = (name: string, order: number, mode: "append" | "replace", text: string, base = contextTextDigest("original default")): ContextTextBundle => ({ name, order, files: [{ entryId: "system/test", path: "context/system/test.md", mode, text, ...(mode === "replace" ? { base } : {}) }] });

it("merges replacement before ordered appends and live state equals preview", () => {
  const texts = setup();
  const bundles = [bundle("second", 2, "append", "second"), bundle("replace", 5, "replace", "new"), bundle("first", 1, "append", "first")];
  const preview = texts.preview(bundles);
  texts.registerBundles(bundles);
  expect(texts.get("system/test")).toBe("new\n\nfirst\n\nsecond");
  expect(preview.entry("system/test")).toEqual(texts.entry("system/test"));
  expect(texts.snapshot().resident.used).toBe(3 - 16 + 5 + 6);
});
it("preserves appends and disables user overrides when the entire default changes", () => {
  for (const user of [true, false]) {
    const texts = setup(user);
    texts.registerBundles([bundle("replace", 0, "replace", "new"), bundle("append", 1, "append", "tail")]);
    const remove = texts.register({ id: "system/test", text: "changed", variables: [], resident: true, owner: user ? { kind: "user-file", path: "/AGENTS.md", exists: true } : { kind: "builtin", pluginId: "test" } });
    expect(texts.get("system/test")).toBe(user ? "changed\n\ntail" : "new\n\ntail");
    expect(texts.snapshot().warnings[0]!.code).toBe(user ? "user-content-changed" : "stale-base");
    remove();
    expect(texts.get("system/test")).toBe("new\n\ntail");
  }
});
it("allows empty system replacement and negative resident usage, reports missing targets and conflicts", () => {
  const texts = setup();
  texts.registerBundles([bundle("empty", 0, "replace", ""), bundle("conflict", 1, "replace", "bad"), { name: "missing", order: 2, files: [{ entryId: "tool/absent/description", path: "context/tool/absent/description.md", mode: "append", text: "missing" }] }]);
  expect(texts.get("system/test")).toBe("");
  expect(texts.snapshot().resident.used).toBe(-16);
  expect(texts.snapshot().warnings.map(w => w.code)).toEqual(["replace-conflict", "missing-entry"]);
});
it("counts bundle system text, skill descriptions and resident appends, excluding auxiliary and special-session text", () => {
  const texts = setup();
  texts.register({ id: "prompt/test", text: "aux", variables: [], resident: false, owner: { kind: "builtin", pluginId: "test" } });
  texts.registerBundles([{ name: "bundle", order: 0, files: [
    { entryId: "system/bundle/bundle", path: "context/system.md", mode: "append", text: "rule" },
    { entryId: "prompt/test", path: "context/prompt/test.md", mode: "append", text: "long auxiliary" },
  ], skills: [{ entryId: "skills/new", path: "context/skills/new/SKILL.md", text: "very long body", description: "description" }] }], { residentLimit: 10 });
  expect(texts.snapshot().resident).toEqual({ used: 15, limit: 10 });
  expect(texts.snapshot().warnings.at(-1)!.code).toBe("resident-limit");
});
it("reports bundle Skill additions without inventing a builtin default or replacement in live state and preview", () => {
  const texts = setup();
  const skill = { entryId: "skills/new", path: "context/skills/new/SKILL.md", text: "---\nname: new\ndescription: New Skill\n---\nbody", description: "New Skill" };
  const bundles = [{ name: "added", order: 0, files: [], skills: [skill] }];
  const preview = texts.preview(bundles);
  const remove = texts.registerBundles(bundles);
  const entry = texts.entry(skill.entryId)!;
  expect(entry).toMatchObject({ owner: { kind: "bundle", bundle: "added" }, finalText: skill.text, contributions: [{ bundle: "added", mode: "skill-add", active: true }] });
  expect(entry).not.toHaveProperty("replacedBy");
  expect(entry).not.toHaveProperty("defaultDigest");
  expect(preview.entry(skill.entryId)).toEqual(entry);
  expect(texts.snapshot().entries.find(item => item.id === skill.entryId)).toMatchObject({ owner: entry.owner });
  const conflict = texts.preview([...bundles, { name: "duplicate", order: 1, files: [], skills: [skill] }]);
  expect(conflict.snapshot().warnings.map(warning => warning.code)).toEqual(["replace-conflict"]);
  expect(conflict.entry(skill.entryId)?.replacedBy).toBeUndefined();
  remove();
  expect(texts.entry(skill.entryId)).toBeUndefined();
});
it("keeps the real default and replacement metadata when a bundle replaces an existing Skill", () => {
  const texts = setup();
  const original = "original Skill";
  texts.register({ id: "skills/existing", text: original, variables: [], resident: true, residentText: "original", owner: { kind: "user-file", path: "/skills/existing/SKILL.md", exists: true } });
  texts.registerBundles([{ name: "override", order: 0, files: [], skills: [{ entryId: "skills/existing", path: "context/skills/existing/SKILL.md", text: "new Skill", description: "new", base: contextTextDigest(original) }] }]);
  expect(texts.entry("skills/existing")).toMatchObject({ owner: { kind: "user-file" }, defaultText: original, defaultDigest: contextTextDigest(original), replacedBy: "override", contributions: [{ mode: "skill-replace", active: true }] });
});
it("validates contribution variables and empty tool replacements without modifying defaults", () => {
  const texts = setup();
  texts.register({ id: "tool/test/description", text: "tool", variables: [], resident: true, owner: { kind: "builtin", pluginId: "test" } });
  const invalid = bundle("bad", 0, "append", "{{unknown}}");
  texts.registerBundles([invalid, { name: "empty", order: 1, files: [{ entryId: "tool/test/description", path: "context/tool/test/description.md", mode: "replace", text: "", base: contextTextDigest("tool") }] }]);
  expect(texts.get("system/test")).toBe("original default");
  expect(texts.get("tool/test/description")).toBe("tool");
  expect(texts.snapshot().warnings.map(w => w.code)).toEqual(["unknown-variable", "invalid-file"]);
});
