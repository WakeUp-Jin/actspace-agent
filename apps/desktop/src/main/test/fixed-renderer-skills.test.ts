import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { installFixedRendererSkill, listFixedRendererSkills, uninstallFixedRendererSkill } from "../runtime-v2/fixed-renderer-skills";

const OFFICIAL_IDS = ["actspace-docs", "data-analysis", "office-docx", "office-pptx", "office-xlsx", "pdf"];

it("lists packaged official Skills by stable id, honors disabling and shows local shadowing", async () => {
  const root = await mkdtemp(join(tmpdir(), "renderer-skills-"));
  const options = { workspaceRoot: join(root, "project"), dataRoot: join(root, "data"), homeDir: join(root, "home"), disabled: ["pdf"] };
  try {
    const initial = await listFixedRendererSkills(options);
    expect(initial.items.map((item) => item.id).sort()).toEqual(OFFICIAL_IDS);
    expect(initial.items.every((item) => item.scope === "official" && !item.removable && !item.shadowed)).toBe(true);
    const pdfSkill = initial.items.find((item) => item.id === "pdf");
    expect(pdfSkill).toMatchObject({ enabledForAgent: false });
    expect(initial.items.filter((item) => item.id !== "pdf").every((item) => item.enabledForAgent)).toBe(true);
    expect(await uninstallFixedRendererSkill(options.dataRoot, pdfSkill?.directory ?? "")).toMatchObject({ ok: false });
    const local = join(options.workspaceRoot, ".actspace/skills/my-pdf"); await mkdir(local, { recursive: true });
    await writeFile(join(local, "SKILL.md"), "---\nid: pdf\nname: My pdf skill\ndescription: custom\n---\nbody");
    const list = await listFixedRendererSkills({ ...options, disabled: [] });
    const byName = (await listFixedRendererSkills({ ...options, disabled: ["My pdf skill"] })).items.find((item) => item.name === "My pdf skill");
    expect(byName?.enabledForAgent).toBe(false);
    expect(list.items).toHaveLength(OFFICIAL_IDS.length + 1);
    expect(list.items[0]).toMatchObject({ name: "My pdf skill", shadowed: false });
    expect(list.items.find((item) => item.scope === "official" && item.id === "pdf")).toMatchObject({ shadowed: true });
    expect(list.items.filter((item) => item.scope === "official" && item.id !== "pdf").every((item) => !item.shadowed)).toBe(true);
  } finally { await rm(root, { recursive: true, force: true }); }
});

it("installs into the user Skill directory, marks only those Skills removable and refuses to remove anything else", async () => {
  const root = await mkdtemp(join(tmpdir(), "renderer-skills-"));
  const options = { workspaceRoot: join(root, "project"), dataRoot: join(root, "data"), homeDir: join(root, "home"), disabled: [] };
  const skillFile = (id: string) => `---\nid: ${id}\nname: ${id}\ndescription: custom\n---\nbody`;
  try {
    // 目录名以两个点开头，也只是用户 Skill 目录里的一个普通子目录。
    const source = join(root, "..dotted-skill"); await mkdir(source); await writeFile(join(source, "SKILL.md"), skillFile("dotted-skill"));
    expect(await installFixedRendererSkill(options.dataRoot, source)).toEqual({ ok: true, name: "dotted-skill" });
    // 直接放在用户 Skill 目录根上的 SKILL.md 列得出来，但不能卸载：那样会删掉整个目录。
    await writeFile(join(options.dataRoot, "skills", "SKILL.md"), skillFile("root-skill"));
    const project = join(options.workspaceRoot, ".actspace/skills/local"); await mkdir(project, { recursive: true }); await writeFile(join(project, "SKILL.md"), skillFile("project-skill"));
    const items = (await listFixedRendererSkills(options)).items;
    const find = (id: string) => items.find((item) => item.id === id);
    expect(find("dotted-skill")).toMatchObject({ removable: true, directory: join(options.dataRoot, "skills", "..dotted-skill") });
    expect(find("root-skill")).toMatchObject({ removable: false });
    expect(find("project-skill")).toMatchObject({ removable: false });
    expect(await uninstallFixedRendererSkill(options.dataRoot, join(options.dataRoot, "skills"))).toMatchObject({ ok: false });
    expect(await uninstallFixedRendererSkill(options.dataRoot, project)).toMatchObject({ ok: false });
    expect(await uninstallFixedRendererSkill(options.dataRoot, join(options.dataRoot, "skills", "..", "home"))).toMatchObject({ ok: false });
    expect(await uninstallFixedRendererSkill(options.dataRoot, find("dotted-skill")?.directory ?? "")).toEqual({ ok: true });
    const after = (await listFixedRendererSkills(options)).items.map((item) => item.id);
    expect(after).not.toContain("dotted-skill");
    expect(after).toEqual(expect.arrayContaining(["root-skill", "project-skill"]));
  } finally { await rm(root, { recursive: true, force: true }); }
});

it("scans the six sources in design order, tags the home directory as actspace-home and no longer reads <home>/.actspace/skills", async () => {
  const root = await mkdtemp(join(tmpdir(), "renderer-skills-"));
  const options = { workspaceRoot: join(root, "project"), dataRoot: join(root, "data"), homeDir: join(root, "home"), disabled: [] };
  const skillFile = (id: string) => `---\nid: ${id}\nname: ${id}\ndescription: custom\n---\nbody`;
  const put = async (dir: string, name: string) => { await mkdir(dir, { recursive: true }); await writeFile(join(dir, "SKILL.md"), skillFile(name)); };
  try {
    await put(join(options.workspaceRoot, ".actspace", "skills", "a"), "from-ws-actspace");
    await put(join(options.workspaceRoot, ".agents", "skills", "b"), "from-ws-agents");
    await put(join(options.workspaceRoot, ".claude", "skills", "c"), "from-ws-claude");
    await put(join(options.dataRoot, "skills", "d"), "from-actspace-home");
    await put(join(options.homeDir, ".agents", "skills", "e"), "from-agents-user");
    await put(join(options.homeDir, ".claude", "skills", "f"), "from-claude-user");
    await put(join(options.dataRoot, ".actspace", "skills", "g"), "from-old-nested-root");
    const items = (await listFixedRendererSkills(options)).items.filter((item) => item.scope !== "official");
    expect(items.map((item) => [item.id, item.source])).toEqual([
      ["from-ws-actspace", ".actspace/skills"],
      ["from-ws-agents", ".agents/skills"],
      ["from-ws-claude", ".claude/skills"],
      ["from-actspace-home", "actspace-home"],
      ["from-agents-user", "agents-user"],
      ["from-claude-user", "claude-user"],
    ]);
  } finally { await rm(root, { recursive: true, force: true }); }
});

it("lists a Skill a context package carries with a package source, not removable, below the project roots and above the user roots", async () => {
  const root = await mkdtemp(join(tmpdir(), "renderer-skills-"));
  const options = { workspaceRoot: join(root, "project"), dataRoot: join(root, "data"), homeDir: join(root, "home"), disabled: [] };
  const skillFile = (id: string) => `---\nid: ${id}\nname: ${id}\ndescription: custom\n---\nbody`;
  try {
    const bundleRoot = join(root, "bundles", "review-kit");
    await mkdir(join(bundleRoot, "context", "skills", "review"), { recursive: true });
    await writeFile(join(bundleRoot, "context", "skills", "review", "SKILL.md"), skillFile("review"));
    const withPackage = await listFixedRendererSkills({ ...options, packageSkills: [{ bundle: "review-kit", root: bundleRoot, path: "context/skills/review/SKILL.md" }] });
    expect(withPackage.items.find((item) => item.id === "review")).toMatchObject({ source: "package:review-kit", scope: "user", removable: false, enabledForAgent: true });
    expect(withPackage.items.filter((item) => item.id !== "review").map((item) => item.id).sort()).toEqual(OFFICIAL_IDS);
    // 没有包 Skill 时和以前一样。
    expect((await listFixedRendererSkills(options)).items.some((item) => item.id === "review")).toBe(false);
  } finally { await rm(root, { recursive: true, force: true }); }
});
