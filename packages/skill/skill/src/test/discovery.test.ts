import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ACTSPACE_HOME_SKILL_SOURCE, discoverSkills } from "../discovery.js";

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))); });

describe("Skill discovery", () => {
  it("keeps root priority, sorted discovery and catalog-only disclosure", async () => {
    const root = await mkdtemp(join(tmpdir(), "actspace-skill-"));
    roots.push(root);
    await mkdir(join(root, ".actspace/skills/common"), { recursive: true });
    await mkdir(join(root, ".agents/skills/common"), { recursive: true });
    await writeFile(join(root, ".actspace/skills/common/SKILL.md"), "---\nid: common\nname: Local\ndescription: local\n---\nlocal body\n");
    await writeFile(join(root, ".agents/skills/common/SKILL.md"), "---\nid: common\nname: Other\ndescription: other\n---\nother body\n");
    const catalog = await discoverSkills({ workspaceRoot: root, officialRoot: false });
    expect(catalog.list()).toHaveLength(1);
    expect(catalog.list()[0]?.source).toBe(".actspace/skills");
    expect(catalog.toPromptCatalog()[0]?.location).toBe(join(root, ".actspace/skills/common/SKILL.md"));
  });
});

it("discovers packaged official resources outside a checkout, with id shadowing and disabling", async () => {
  const root = await mkdtemp(join(tmpdir(), "official-discovery-")); roots.push(root);
  const options = { workspaceRoot: root };
  const official = (await discoverSkills(options)).list();
  const officialIds = ["actspace-docs", "data-analysis", "office-docx", "office-pptx", "office-xlsx", "pdf"];
  expect(official.map(skill => skill.id)).toEqual(officialIds);
  expect(official.every(skill => skill.source === "actspace-official@3")).toBe(true);
  expect((await discoverSkills({ ...options, disabled: officialIds })).list()).toEqual([]);
  const local = join(root, ".actspace/skills/override"); await mkdir(local, { recursive: true });
  await writeFile(join(local, "SKILL.md"), "---\r\nid: pdf\r\nname: Local Development\r\ndescription: override\r\n---\r\nbody");
  const shadowed = (await discoverSkills(options)).list();
  expect(shadowed).toHaveLength(officialIds.length);
  expect(shadowed.find(skill => skill.id === "pdf")).toEqual(expect.objectContaining({ name: "Local Development", source: ".actspace/skills" }));
  expect((await discoverSkills({ ...options, disabled: ["Local Development"] })).list().map(skill => skill.id)).not.toContain("pdf");
});

it("scans workspace roots, then <dataRoot>/skills, ~/.agents/skills and ~/.claude/skills, and ignores the old <dataRoot>/.actspace/skills", async () => {
  const root = await mkdtemp(join(tmpdir(), "skill-order-")); roots.push(root);
  const workspaceRoot = join(root, "work"); const dataRoot = join(root, "data"); const homeDir = join(root, "home");
  const skill = async (base: string, id: string, label: string) => {
    await mkdir(join(base, id), { recursive: true });
    await writeFile(join(base, id, "SKILL.md"), `---\nid: ${id}\nname: ${id}\ndescription: ${label}\n---\nbody`);
  };
  await skill(join(workspaceRoot, ".claude/skills"), "a", "workspace-claude");
  await skill(join(dataRoot, "skills"), "a", "home");
  await skill(join(dataRoot, "skills"), "b", "home");
  await skill(join(homeDir, ".agents/skills"), "b", "agents-user");
  await skill(join(homeDir, ".agents/skills"), "c", "agents-user");
  await skill(join(homeDir, ".claude/skills"), "c", "claude-user");
  await skill(join(homeDir, ".claude/skills"), "d", "claude-user");
  await skill(join(dataRoot, ".actspace/skills"), "legacy", "old root");
  const catalog = await discoverSkills({ workspaceRoot, dataRoot, homeDir, officialRoot: false });
  expect(Object.fromEntries(catalog.list().map(item => [item.id, item.source]))).toEqual({
    a: ".claude/skills", b: ACTSPACE_HOME_SKILL_SOURCE, c: "agents-user", d: "claude-user",
  });
  expect(ACTSPACE_HOME_SKILL_SOURCE).toBe("actspace-home");
});

it("retains shadowed global candidates and whole-file base digests", async () => {
  const root = await mkdtemp(join(tmpdir(), "package-discovery-")); roots.push(root);
  const work = join(root, "work"), data = join(root, "data");
  const write = async (path: string, description: string) => { await mkdir(join(path, "review"), { recursive: true }); await writeFile(join(path, "review/SKILL.md"), `---\nname: review\ndescription: ${description}\nbase: 123456789abc\n---\nSame body`); };
  await write(join(data, "skills"), "Global"); await write(join(work, ".agents/skills"), "Project");
  const input = { workspaceRoot: work, dataRoot: data, officialRoot: false as const };
  const catalog = await discoverSkills(input);
  expect(catalog.get("review")!.description).toBe("Project");
  expect(catalog.get("review")!.base).toBe("123456789abc");
  expect(catalog.all()).toHaveLength(2);
  expect(catalog.all()[0]!.contentDigest).toBe(catalog.all()[1]!.contentDigest);
  expect(catalog.all()[0]!.fileDigest).not.toBe(catalog.all()[1]!.fileDigest);
});
