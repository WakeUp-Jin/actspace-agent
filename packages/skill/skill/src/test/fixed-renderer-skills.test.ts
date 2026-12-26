import { mkdtemp, mkdir, readdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { discoverSkills, parseSkillText } from "../discovery.js";
import { installFixedRendererSkill, listFixedRendererSkills, uninstallFixedRendererSkill } from "../fixed-renderer-skills.js";

const OFFICIAL_IDS = ["actspace-docs", "data-analysis", "office-docx", "office-pptx", "office-xlsx", "pdf"];

it("derives missing skill ids from Windows directories and preserves the original file for provenance", () => {
  const text = "---\r\ndescription: 预览\r\n---\r\n正文\r\n";
  const path = String.raw`D:\示例 项目\skills\win-notes\SKILL.md`;
  const plain = parseSkillText(text, path, "test");
  expect(plain).toMatchObject({ id: "win-notes", name: "win-notes", fileText: text });
  const original = `\uFEFF${text}`;
  const bom = parseSkillText(original, path, "test");
  expect(bom).toMatchObject({ id: "win-notes", fileText: original, contentDigest: plain?.contentDigest });
  expect(bom?.fileDigest).not.toBe(plain?.fileDigest);
});

it("ignores only the retired managed diagnostic Skill in the ActSpace home", async () => {
  const root = await mkdtemp(join(tmpdir(), "retired-skill-"));
  const opts = { workspaceRoot: root, dataRoot: join(root, "data"), homeDir: join(root, "home"), disabled: [] };
  const dir = join(opts.dataRoot, "skills", "browser-bridge");
  const file = join(dir, "SKILL.md");
  const text = "---\nname: browser-bridge\ndescription: Use only to diagnose or repair Browser Bridge when the standard browser_* tools report that the native host, socket, or Chrome extension is unavailable.\n---\n";
  try {
    await mkdir(dir, { recursive: true });
    await writeFile(file, text);
    expect((await discoverSkills(opts)).get("browser-bridge")).toBeUndefined();
    expect((await listFixedRendererSkills(opts)).items.some(item => item.id === "browser-bridge")).toBe(false);
    expect(parseSkillText(text, file, ".agents/skills")?.id).toBe("browser-bridge");
    await writeFile(file, "---\nname: browser-bridge\ndescription: Custom\n---\n");
    expect((await discoverSkills(opts)).get("browser-bridge")?.description).toBe("Custom");
    expect((await listFixedRendererSkills(opts)).items.some(item => item.id === "browser-bridge")).toBe(true);
  } finally { await rm(root, { recursive: true, force: true }); }
});

for (const filename of ["SKILL.md", "skill.md"]) {
  it.skipIf(filename !== "SKILL.md" && process.platform !== "win32")(`installs, lists and disables a UTF-8 BOM ${filename} consistently`, async () => {
    const root = await mkdtemp(join(tmpdir(), "技能 目录 "));
    const opts = { workspaceRoot: join(root, "workspace"), dataRoot: join(root, "data"), homeDir: join(root, "home"), disabled: [] };
    const source = join(root, "win-notes");
    try {
      await mkdir(source);
      await writeFile(join(source, filename), "\uFEFF---\r\ndescription: 中文测试\r\n---\r\n# 示例");
      expect(await installFixedRendererSkill(opts.dataRoot, source)).toEqual({ ok: true, name: "win-notes" });
      const list = await listFixedRendererSkills(opts);
      expect(list.items.find(item => item.id === "win-notes")).toMatchObject({ description: "中文测试", removable: true });
      const runtime = { ...opts, officialRoot: false as const };
      expect((await discoverSkills(runtime)).list().map(item => item.id)).toEqual(["win-notes"]);
      expect((await discoverSkills({ ...runtime, disabled: ["win-notes"] })).list()).toEqual([]);
    } finally { await rm(root, { recursive: true, force: true }); }
  });
}

it("returns actionable results for an empty skill directory and a duplicate installation", async () => {
  const root = await mkdtemp(join(tmpdir(), "skill-errors-"));
  const dataRoot = join(root, "data"), source = join(root, "notes");
  try {
    await mkdir(source);
    expect(await installFixedRendererSkill(dataRoot, source)).toMatchObject({ ok: false, error: expect.stringContaining("SKILL.md") });
    await writeFile(join(source, "SKILL.md"), "---\nname: notes\ndescription: 旧版\n---\n旧版");
    expect((await installFixedRendererSkill(dataRoot, source)).ok).toBe(true);
    await writeFile(join(source, "SKILL.md"), "---\nname: notes\ndescription: 新版\n---\n新版");
    expect(await installFixedRendererSkill(dataRoot, source)).toMatchObject({ ok: false, error: expect.stringContaining("同名目录") });
    expect((await discoverSkills({ dataRoot, workspaceRoot: root, officialRoot: false })).get("notes")?.description).toBe("旧版");
  } finally { await rm(root, { recursive: true, force: true }); }
});

it("never merges an installation into an existing folder, even when no filenames overlap", async () => {
  const root = await mkdtemp(join(tmpdir(), "skill-reserve-"));
  try {
    const dataRoot = join(root, "data"), target = join(dataRoot, "skills", "notes"), source = join(root, "notes");
    await mkdir(target, { recursive: true });
    await writeFile(join(target, "keep.md"), "原件");
    await mkdir(source);
    await writeFile(join(source, "SKILL.md"), "---\nname: notes\ndescription: 新版\n---\n新版");
    await writeFile(join(source, "A.md"), "仅在安装来源中");
    expect(await installFixedRendererSkill(dataRoot, source)).toMatchObject({ ok: false, error: expect.stringContaining("同名目录") });
    expect(await readdir(target)).toEqual(["keep.md"]);
  } finally { await rm(root, { recursive: true, force: true }); }
});

it("chooses the first folder for duplicate ids even when its title sorts last", async () => {
  const root = await mkdtemp(join(tmpdir(), "skill-order-"));
  try {
    const opts = { workspaceRoot: root, dataRoot: join(root, "data"), homeDir: join(root, "home"), disabled: ["Z Notes"] };
    for (const [dir, name] of [["first", "Z Notes"], ["last", "A Notes"]]) {
      const folder = join(opts.dataRoot, "skills", dir);
      await mkdir(folder, { recursive: true });
      await writeFile(join(folder, "SKILL.md"), `---\nid: notes\nname: ${name}\ndescription: 测试\n---\n正文`);
    }
    const active = (await listFixedRendererSkills(opts)).items.filter(item => item.id === "notes" && !item.shadowed);
    expect(active).toMatchObject([{ name: "Z Notes", enabledForAgent: false }]);
    const runtime = { ...opts, officialRoot: false as const };
    expect((await discoverSkills({ ...runtime, disabled: [] })).get("notes")?.path).toBe(active[0].location);
    expect((await discoverSkills(runtime)).list()).toEqual([]);
  } finally { await rm(root, { recursive: true, force: true }); }
});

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
