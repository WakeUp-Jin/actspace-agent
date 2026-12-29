import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { MAIN_AGENT_DESCRIPTOR } from "@actspace/agent";
import { SkillCatalog } from "@actspace/skill";
import { ContextTextRegistry } from "../../../context-texts/src/registry.js";
import { contextTextDigest } from "../../../context-texts/src/files.js";
import { registerCoreTexts, createCoreContributors } from "../core-contributors.js";
import { prepareRuntimePromptSource } from "../host-context.js";
import { createSelectedSkillContributor } from "../skills/contributor.js";
import { UserContextTexts } from "../user-texts.js";
const paths: string[] = [];
afterEach(async () => { await Promise.all(paths.splice(0).map(path => rm(path, { recursive: true, force: true }))); });
it("registers every core variant without changing its prompt bytes", async () => {
  const texts = new ContextTextRegistry(), remove = registerCoreTexts(texts);
  for (const profile of ["agent", "chat"] as const) for (const bundled of [false, true]) {
    const items = createCoreContributors({ scopeId: "s", agent: MAIN_AGENT_DESCRIPTOR, host: { hostKind: "desktop", capabilityCeiling: [], runtimeContract: "actspace.runtime.v2", invocationId: "test" }, workspaceRoot: "/", instructions: [], skills: new SkillCatalog(), profile, deliverables: true, scripting: { scratchDirectory: () => "/tmp", ...(bundled ? { python: { version: "3", corePackages: [], extensionPackages: [], extensionInstalled: () => false } } : {}) } });
    for (const item of items) if (item.kind === "prompt-section") {
      const output = await item.resolve({ selectedSkillIds: [] } as never);
      if (!output.entry) continue;
      expect(texts.get(output.entry.id, output.entry.variables)).toBe(output.value);
    }
  }
  remove();
  expect(texts.list()).toEqual([]);
});
it("keeps duplicate global rules omitted without context files and supports appending to absent global rules", async () => {
  const root = await mkdtemp(join(tmpdir(), "context-rule-entry-")); paths.push(root);
  const home = join(root, "home"); await mkdir(join(home, ".agents"), { recursive: true });
  await writeFile(join(root, "AGENTS.md"), "same"); await writeFile(join(home, ".agents/AGENTS.md"), "same");
  const source = await prepareRuntimePromptSource({ dataRoot: root, workspaceRoot: root, homeDir: home });
  const texts = new ContextTextRegistry(), user = new UserContextTexts(texts);
  expect(await user.resolve(source)).toBe(source);
  expect(source.instructions).toHaveLength(1);
  await rm(join(home, ".agents/AGENTS.md"));
  const missing = await prepareRuntimePromptSource({ dataRoot: root, workspaceRoot: root, homeDir: home });
  await user.resolve(missing);
  expect(texts.entry("system/host/shared-user-instructions")!.owner).toMatchObject({ kind: "user-file", exists: false });
  texts.registerBundles([{ name: "rule", order: 0, files: [{ entryId: "system/host/shared-user-instructions", path: "context/system/host/shared-user-instructions.md", mode: "append", text: "Appended" }] }]);
  expect((await user.resolve(missing)).instructions.map(rule => rule.id)).toContain("host/shared-user-instructions");
  user.dispose();
});
it("uses bundle Skills over global Skills, retains project priority, stops user overrides after any SKILL.md change, and withdraws immediately", async () => {
  const root = await mkdtemp(join(tmpdir(), "context-skill-entry-")); paths.push(root);
  const work = join(root, "work"), data = join(root, "data"), home = join(root, "home"), pack = join(root, "pack");
  await Promise.all([work, data, home, pack].map(path => mkdir(path)));
  const text = (description: string) => `---\nname: review\ndescription: ${description}\n---\nBody`;
  const original = text("Global");
  const writeSkill = async (directory: string, value: string) => { await mkdir(join(directory, "review"), { recursive: true }); await writeFile(join(directory, "review/SKILL.md"), value); };
  await writeSkill(join(data, "skills"), original);
  const bundleText = text("Bundle").replace("---\n", `---\nbase: ${contextTextDigest(original)}\n`);
  await writeSkill(join(pack, "context/skills"), bundleText);
  const texts = new ContextTextRegistry(), user = new UserContextTexts(texts);
  const read = () => prepareRuntimePromptSource({ dataRoot: data, workspaceRoot: work, homeDir: home });
  await user.resolve(await read());
  const withdraw = texts.registerBundles([{ name: "bundle", root: pack, order: 0, files: [], skills: [{ entryId: "skills/review", path: "context/skills/review/SKILL.md", text: bundleText, description: "Bundle", base: contextTextDigest(original) }] }]);
  const source = await read();
  expect((await user.resolve(source)).skills.get("review")!.description).toBe("Bundle");
  expect((await user.resolve(source)).skills.get("review")!.path).toBe(join(pack, "context/skills/review/SKILL.md"));
  await writeSkill(join(work, ".agents/skills"), text("Project"));
  expect((await user.resolve(await read())).skills.get("review")!.description).toBe("Project");
  await rm(join(work, ".agents"), { recursive: true });
  await writeSkill(join(data, "skills"), text("Changed description"));
  const changed = await read();
  expect((await user.resolve(changed)).skills.get("review")!.description).toBe("Changed description");
  expect(texts.entry("skills/review")!.warnings[0]!.code).toBe("user-content-changed");
  await user.resolve(source);
  withdraw();
  expect((await user.resolve(source)).skills.get("review")!.description).toBe("Global");
  expect((await new UserContextTexts(new ContextTextRegistry()).resolve(source)).skills.get("review")!.description).toBe("Global");
  user.dispose();
});

it("lists and selects a disposable plugin Skill without relying on separately installed files", async () => {
  const texts = new ContextTextRegistry(), owner = new UserContextTexts(texts);
  const source = { skills: new SkillCatalog(), instructions: [], warnings: [] };
  const text = "---\nname: computer-use\ndescription: Control a window\n---\nOperate visually.";
  const remove = texts.register({ id: "skills/computer-use", text, resident: true, variables: [],
    owner: { kind: "builtin", pluginId: "actspace.computer-use", embeddedSkill: true } });
  const { skills } = await owner.resolve(source);
  expect(skills.list()).toMatchObject([{ id: "computer-use", description: "Control a window" }]);
  const chosen = createSelectedSkillContributor(skills, "s", ["computer-use"]);
  expect((await chosen.resolve({} as never)).value).toMatchObject([{ content: text }]);
  remove();
  expect((await owner.resolve(source)).skills.list()).toEqual([]);
  owner.dispose();
});
