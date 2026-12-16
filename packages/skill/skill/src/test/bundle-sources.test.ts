import { join } from "node:path";
import { expect, it } from "vitest";
import type { ContextTextBundle } from "@actspace/shared";
import { ContextTextRegistry } from "../../../../context/context-texts/src/registry.js";
import { packageSkills } from "../bundle-sources.js";

const bundle = (name: string, root = `/${name}`): ContextTextBundle => ({
  name, root, order: 0, files: [], skills: [{
    entryId: "skills/review", path: "context/skills/review/SKILL.md", description: name,
    text: `---\nname: review\ndescription: ${name}\n---\nBody`,
  }],
});

it("reads service snapshots without rescanning and follows registry generation withdrawal", () => {
  const texts = new ContextTextRegistry(), other = new ContextTextRegistry();
  const old = texts.registerBundles([bundle("old")]);
  const newer = texts.registerBundles([bundle("new")]);
  expect(packageSkills(texts).get("review")).toMatchObject({ description: "new", path: join("/new", "context/skills/review/SKILL.md"), source: "package:new" });
  expect(packageSkills(other).list()).toEqual([]);
  newer();
  expect(packageSkills(texts).get("review")?.description).toBe("old");
  old();
  const latest = texts.registerBundles([bundle("latest")]);
  old();
  expect(packageSkills(texts).get("review")?.description).toBe("latest");
  latest();
  expect(packageSkills(texts).list()).toEqual([]);
});

it("uses preview's active contributions and its optional artifact root", () => {
  const texts = new ContextTextRegistry();
  const candidate = bundle("draft");
  expect(packageSkills(texts.preview([candidate])).get("review")?.path).toBe(join("/draft", "context/skills/review/SKILL.md"));
  const { root: _root, ...withoutRoot } = candidate;
  expect(packageSkills(texts.preview([withoutRoot])).get("review")?.path).toBe(join("context", "skills", "review", "SKILL.md"));
  texts.register({ id: "skills/review", text: "changed default", variables: [], resident: true, owner: { kind: "user-file", path: "/global/SKILL.md", exists: true } });
  expect(packageSkills(texts.preview([candidate])).list()).toEqual([]);
  expect(texts.snapshot().bundles).toEqual([]);
});
