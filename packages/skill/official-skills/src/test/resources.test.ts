import { expect, it } from "vitest";
import { access, readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { SCRIPTING_SKILL_IDS, actspaceDocsRoot, officialSkillsRoot } from "../index.js";
it("ships scripting skills that target the bundled interpreter and never pip install", async () => {
  for (const id of SCRIPTING_SKILL_IDS) {
    const skill = await readFile(join(officialSkillsRoot, id, "SKILL.md"), "utf8");
    const frontmatter = /^---\n([\s\S]*?)\n---\n/.exec(skill)?.[1] ?? "";
    expect(frontmatter, id).toContain(`name: ${id}`);
    expect(frontmatter, id).toMatch(/^description: ".+"$/m);
    expect(skill, id).toContain("actspace-python");
    expect(skill, id).toContain("scratchDirectory");
    expect(skill, id).not.toContain("$ACTSPACE_SCRATCH");
    expect(skill, id).not.toMatch(/^\s*pip install/m);
  }
});
it("keeps the upstream Apache license next to every adapted skill", async () => {
  for (const id of ["office-docx", "office-xlsx", "office-pptx", "pdf"]) {
    const license = await readFile(join(officialSkillsRoot, id, "LICENSE.txt"), "utf8");
    expect(license, id).toContain("Apache License");
    expect(await readFile(join(officialSkillsRoot, id, "SKILL.md"), "utf8"), id).toContain("license: Complete terms in LICENSE.txt");
  }
  await access(join(officialSkillsRoot, "pdf/scripts/pdf_to_images.py"));
});
it("points the PDF, Word and PowerPoint skills at read_document when it is in the tool list", async () => {
  for (const id of ["pdf", "office-docx", "office-pptx"]) {
    expect(await readFile(join(officialSkillsRoot, id, "SKILL.md"), "utf8"), id).toContain("read_document");
  }
  for (const id of ["office-xlsx", "data-analysis"]) {
    expect(await readFile(join(officialSkillsRoot, id, "SKILL.md"), "utf8"), id).not.toContain("read_document");
  }
});

const DOCS_REFERENCES = ["locate", "workflow", "bundle", "composition", "extension-points", "tool-design", "configuration", "modify-builtin", "decoupling", "recovery", "verification"];

async function markdownFiles(dir: string): Promise<string[]> {
  const out: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await markdownFiles(full)));
    else if (entry.name.endsWith(".md")) out.push(full);
  }
  return out;
}

it("actspace-docs SKILL.md names the four tools, says loading is not authorization and has frontmatter", async () => {
  const skill = await readFile(join(actspaceDocsRoot, "SKILL.md"), "utf8");
  const frontmatter = /^---\n([\s\S]*?)\n---\n/.exec(skill)?.[1] ?? "";
  expect(frontmatter).toContain("name: actspace-docs");
  expect(frontmatter).toMatch(/^description: ".+"$/m);
  for (const tool of ["harness_inspect", "plugin_edit_start", "plugin_edit_submit", "plugin_edit_discard"]) expect(skill, tool).toContain(tool);
  expect(skill).toContain("不等于获得修改授权");
});

it("actspace-docs ships the eleven hand-written references", async () => {
  for (const name of DOCS_REFERENCES) {
    const text = await readFile(join(actspaceDocsRoot, "references", `${name}.md`), "utf8");
    expect(text.length, name).toBeGreaterThan(200);
    // Every reference opens with one sentence on when to read it.
    expect(text.split("\n").find((line, index) => index > 0 && line.trim() !== ""), name).toMatch(/^什么时候读：/);
  }
});

it("actspace-docs routing table points only at files that exist", async () => {
  const skill = await readFile(join(actspaceDocsRoot, "SKILL.md"), "utf8");
  const paths = [...new Set([...skill.matchAll(/`((?:references|templates)\/[^`\s]+)`/g)].map((match) => match[1]!))];
  for (const name of DOCS_REFERENCES) expect(paths, name).toContain(`references/${name}.md`);
  for (const path of ["references/api/", "references/plugins/index.md", "templates/tool-bundle/"]) expect(paths, path).toContain(path);
  for (const path of paths) await access(join(actspaceDocsRoot, path)).catch(() => { throw new Error(`routing table mentions ${path}, which does not exist`); });
});

it("actspace-docs never mentions the V1 plugin_manager tool", async () => {
  for (const file of await markdownFiles(actspaceDocsRoot)) expect(await readFile(file, "utf8"), file).not.toContain("plugin_manager");
});

it("distinguishes a failed load from an interrupted activation after merge in the recovery reference", async () => {
  const text = await readFile(join(actspaceDocsRoot, "references", "recovery.md"), "utf8");
  expect(text).toMatch(/合并前加载失败，`main` 不变[\s\S]*main 已合并[\s\S]*apply-failed[\s\S]*同名修改再次申请[\s\S]*pending-idle[\s\S]*restart-required/);
});

it("routes a Space ID to the local session map", async () => {
  expect(await readFile(join(actspaceDocsRoot, "SKILL.md"), "utf8")).toContain("Space ID");
  const locate = await readFile(join(actspaceDocsRoot, "references", "locate.md"), "utf8");
  for (const field of ["space.json", "coordinator.sessionId", "members", "removedMembers", "journal.jsonl", "transcript.md"]) expect(locate).toContain(field);
});
