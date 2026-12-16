import { mkdir, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { writeApprovedState } from "@actspace/boot";
import { ContextTextRegistry } from "@actspace/context-texts";
import { recordMainHead, headOf, runGit } from "@actspace/harness-repo";
import { registerPluginEditNoticeTexts } from "../texts.js";
import { checkoutEdit, commitFiles, setup } from "./edits-fixture.js";
import { cleanTempDirs } from "./fixtures.js";

afterEach(cleanTempDirs);

const agent = "agt_review_target";
const tool = "tool/read_file/description";
async function write(root: string, path: string, text: string) {
  const file = join(root, path);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, text);
}
const append = (text: string) => `---\nmode: append\n---\n${text}`;

it.each(["agent", "growth", "base", "delete"] as const)("reviews only this %s proposal's texts against its own approved baseline", async kind => {
  const t = await setup({ approve: async () => ({ approved: false }) });
  const texts = new ContextTextRegistry();
  registerPluginEditNoticeTexts(texts);
  for (const id of [tool, "prompt/session-title", "message/tool-output/truncated-by-window", "system/host/user-instructions"]) {
    texts.register({ id, owner: { kind: "builtin", pluginId: "fixture" }, text: "Default text", resident: true, variables: [] });
  }
  const oldText = "Existing private guidance";
  const ownFile = `agents/${agent}/context/${tool}.md`;
  await write(t.repo, ownFile, append(oldText));
  await runGit(t.repo, ["add", "."]);
  await runGit(t.repo, ["commit", "-m", "target Agent's approved text"]);
  await recordMainHead(t.dataRoot, (await runGit(t.repo, ["rev-parse", "main"])).stdout.trim());
  await writeApprovedState(t.dataRoot, { schemaVersion: 1, fallbacks: [], approved: { commit: (await headOf(t.repo))!, bundles: {}, hostEntries: [], hostDigest: "fixture" } }, agent);

  // Other Agents add shared-pool files after this Agent's approval. main uses these texts, the target does not.
  const foreignIds = ["prompt/session-title", "message/tool-output/truncated-by-window", "system/host/user-instructions"];
  await write(t.repo, "harness.yml", "bundles: [foreign]\noverrides: []\n");
  await write(t.repo, "agents/agt_other/harness.yml", "bundles: [foreign]\noverrides: []\n");
  await write(t.repo, "bundles/foreign/package.json", JSON.stringify({ name: "foreign", version: "1", type: "module", description: "Other Agent and base texts" }));
  await write(t.repo, "bundles/foreign/patch.yml", "[]\n");
  const foreignFiles = foreignIds.map(id => ({ entryId: id, mode: "replace" as const, base: texts.entry(id)!.defaultDigest!, path: `context/${id}.md`, text: `FOREIGN_${id}` }));
  for (const file of foreignFiles) await write(t.repo, `bundles/foreign/${file.path}`, `---\nmode: replace\nbase: ${file.base}\n---\n${file.text}`);
  const skillText = "---\nname: foreign\ndescription: Other Agent skill\n---\nForeign body\n";
  await write(t.repo, "bundles/foreign/context/skills/foreign/SKILL.md", skillText);
  await runGit(t.repo, ["add", "."]);
  await runGit(t.repo, ["commit", "-m", "unrelated Agent and base text changes"]);
  await recordMainHead(t.dataRoot, (await runGit(t.repo, ["rev-parse", "main"])).stdout.trim());
  texts.registerBundles([{ name: "foreign", order: 0, files: foreignFiles, skills: [{ entryId: "skills/foreign", path: "context/skills/foreign/SKILL.md", text: skillText, description: "Other Agent skill" }] }], kind === "growth" ? { residentLimit: 1 } : undefined);
  if (kind === "base") await writeApprovedState(t.dataRoot, { schemaVersion: 1, fallbacks: [], approved: { commit: (await headOf(t.repo))!, bundles: {}, hostEntries: [], hostDigest: "fixture" } });
  const edits = t.another({ contextTexts: () => texts, ...(kind === "growth" ? { agents: { targetOf: () => ({ kind: "base" as const }), exists: async () => false, create: async () => { throw new Error("Rejected edits must not create an Agent"); } } } : {}) });
  await edits.open();
  const scope = kind === "base" ? { agentId: "main" } : kind === "growth" ? { sessionId: "ordinary" } : { agentId: agent };
  const { record } = await checkoutEdit(edits, { name: "one-text", purpose: "Only change my tool guidance", sessionId: "ordinary", ...scope });
  const file = kind === "base" ? "bundles/foreign/context/prompt/session-title.md" : `agents/${record.agentId}/context/${tool}.md`;
  const added = "New private guidance";
  if (kind === "delete") await rm(join(record.worktree, file));
  else await write(record.worktree, file, append(kind === "agent" ? `${oldText}\n${added}` : added));
  await commitFiles(record);
  expect(await edits.submit("one-text", "Only one text", {}, {}, scope)).toMatchObject({ application: "rejected" });
  const review = t.approvals.at(-1)!;
  expect(review.files).toHaveLength(1);
  expect(review.changes.context).toHaveLength(1);
  expect(review.changes.context![0]).toMatchObject({ entryId: kind === "base" ? "prompt/session-title" : tool, mode: kind === "delete" ? "delete" : "append",
    residentDelta: kind === "agent" ? added.length + 1 : kind === "delete" ? -oldText.length : kind === "base" ? "Default text".length + added.length - `FOREIGN_prompt/session-title`.length : added.length });
  expect(review.summary.filter(line => /^(追加文本|覆盖文本|删除文本改动|新增 Skill|覆盖 Skill)/.test(line))).toHaveLength(1);
  if (kind !== "base") {
    expect(JSON.stringify(review.changes.context)).not.toContain("FOREIGN_");
    expect(review.summary.join("\n")).not.toContain("foreign");
  }
}, 60_000);

it.each(["base", "agent"] as const)("reviews a profile-only text bundle disable for %s", async kind => {
  const t = await setup({ approve: async () => ({ approved: false }) });
  const texts = new ContextTextRegistry();
  registerPluginEditNoticeTexts(texts);
  texts.register({ id: tool, owner: { kind: "builtin", pluginId: "fixture" }, text: "Default text", resident: true, variables: [] });
  const profile = kind === "base" ? "harness.yml" : `agents/${agent}/harness.yml`;
  const sharedText = "Shared guidance";
  await write(t.repo, profile, "bundles: [shared]\noverrides: []\n");
  await write(t.repo, "bundles/shared/package.json", JSON.stringify({ name: "shared", version: "1", type: "module", description: "Shared texts" }));
  await write(t.repo, "bundles/shared/patch.yml", "[]\n");
  await write(t.repo, `bundles/shared/context/${tool}.md`, append(sharedText));
  if (kind === "agent") await write(t.repo, `agents/${agent}/context/${tool}.md`, append("Private guidance"));
  await runGit(t.repo, ["add", "."]);
  await runGit(t.repo, ["commit", "-m", "Approved shared text bundle"]);
  await recordMainHead(t.dataRoot, (await runGit(t.repo, ["rev-parse", "main"])).stdout.trim());
  await writeApprovedState(t.dataRoot, { schemaVersion: 1, fallbacks: [], approved: { commit: (await headOf(t.repo))!, bundles: {}, hostEntries: [], hostDigest: "fixture" } }, kind === "agent" ? agent : undefined);
  if (kind === "base") texts.registerBundles([{ name: "shared", order: 0, files: [{ entryId: tool, path: `context/${tool}.md`, mode: "append", text: sharedText }] }]);
  const edits = t.another({ contextTexts: () => texts });
  await edits.open();
  const scope = { agentId: kind === "base" ? "main" : agent };
  const { record } = await checkoutEdit(edits, { name: "disable-text", purpose: "Disable an existing text bundle", sessionId: "ordinary", ...scope });
  await write(record.worktree, profile, "bundles: []\noverrides: []\n");
  await commitFiles(record);
  expect(await edits.submit("disable-text", "Only change the enabled list", {}, {}, scope)).toMatchObject({ application: "rejected" });
  const review = t.approvals.at(-1)!;
  expect(review.files).toMatchObject([{ path: profile, status: "modified" }]);
  expect(review.changes.context).toMatchObject([{ entryId: tool, mode: "delete", residentDelta: -sharedText.length,
    finalText: kind === "base" ? "Default text" : "Default text\n\nPrivate guidance" }]);
}, 60_000);

it.each(["growth", "base", "agent"] as const)("keeps the unused bundle warning without inventing a text deletion for %s", async kind => {
  const t = await setup({ approve: async () => ({ approved: false }) });
  const texts = new ContextTextRegistry();
  registerPluginEditNoticeTexts(texts);
  texts.register({ id: tool, owner: { kind: "builtin", pluginId: "fixture" }, text: "Default text", resident: true, variables: [] });
  if (kind === "agent") {
    await write(t.repo, `agents/${agent}/context/${tool}.md`, append("Unchanged private guidance"));
    await runGit(t.repo, ["add", "."]);
    await runGit(t.repo, ["commit", "-m", "Agent private text"]);
    await recordMainHead(t.dataRoot, (await runGit(t.repo, ["rev-parse", "main"])).stdout.trim());
    await writeApprovedState(t.dataRoot, { schemaVersion: 1, fallbacks: [], approved: { commit: (await headOf(t.repo))!, bundles: {}, hostEntries: [], hostDigest: "fixture" } }, agent);
  }
  const edits = t.another({ contextTexts: () => texts, ...(kind === "growth" ? { agents: { targetOf: () => ({ kind: "base" as const }), exists: async () => false, create: async () => { throw new Error("Rejected edits must not create an Agent"); } } } : {}) });
  await edits.open();
  const scope = kind === "base" ? { agentId: "main" } : kind === "growth" ? { sessionId: "ordinary" } : { agentId: agent };
  const { record } = await checkoutEdit(edits, { name: "unused-text", purpose: "Write a text bundle without enabling it", sessionId: "ordinary", ...scope });
  const file = `bundles/unused/context/${tool}.md`;
  await write(record.worktree, file, append("Not enabled"));
  await commitFiles(record);
  expect(await edits.submit("unused-text", "Only a new unused file", {}, {}, scope)).toMatchObject({ application: "rejected" });
  const review = t.approvals.at(-1)!;
  expect(review.files).toMatchObject([{ path: file, status: "added" }]);
  expect(review.changes.context).toEqual([]);
  expect(review.summary).toEqual(["插件包 unused 已写好但没有启用：它不在 harness.yml 的 bundles 里，不会加载"]);
  if (kind === "growth") expect(review.agent).toMatchObject({ isNew: true });
}, 60_000);

it.each(["base", "agent"] as const)("filters unrelated warnings but preserves a touched warning for %s", async kind => {
  const t = await setup({ approve: async () => ({ approved: false }) });
  const texts = new ContextTextRegistry();
  registerPluginEditNoticeTexts(texts);
  const warnedId = "system/core/warned";
  texts.register({ id: warnedId, owner: { kind: "builtin", pluginId: "fixture" }, text: "Default {{name}}", variables: ["name"], resident: true });
  texts.register({ id: tool, owner: { kind: "builtin", pluginId: "fixture" }, text: "Default tool", variables: [], resident: true });
  const bundle = kind === "base" ? "shared" : "agent-context";
  const prefix = kind === "base" ? "bundles/shared" : `agents/${agent}`;
  const warningPath = `context/${warnedId}.md`;
  const replacement = (body: string) => `---\nmode: replace\nbase: ${texts.entry(warnedId)!.defaultDigest}\n---\n${body}`;
  if (kind === "base") {
    await write(t.repo, "harness.yml", "bundles: [shared]\noverrides: []\n");
    await write(t.repo, "bundles/shared/package.json", JSON.stringify({ name: "shared", version: "1", type: "module", description: "Shared texts" }));
    await write(t.repo, "bundles/shared/patch.yml", "[]\n");
    texts.registerBundles([{ name: bundle, order: 0, files: [{ entryId: warnedId, path: warningPath, mode: "replace", base: texts.entry(warnedId)!.defaultDigest, text: "Missing variable" }] }]);
  }
  await write(t.repo, `${prefix}/${warningPath}`, replacement("Missing variable"));
  await runGit(t.repo, ["add", "."]);
  await runGit(t.repo, ["commit", "-m", "Approved text with a missing-variable warning"]);
  await recordMainHead(t.dataRoot, (await runGit(t.repo, ["rev-parse", "main"])).stdout.trim());
  await writeApprovedState(t.dataRoot, { schemaVersion: 1, fallbacks: [], approved: { commit: (await headOf(t.repo))!, bundles: {}, hostEntries: [], hostDigest: "fixture" } }, kind === "agent" ? agent : undefined);
  const edits = t.another({ contextTexts: () => texts });
  await edits.open();
  const scope = { agentId: kind === "base" ? "main" : agent };
  // Same bundle, different entry must not inherit the warning.
  const unrelated = await checkoutEdit(edits, { name: "unrelated-warning", purpose: "Change a different entry", sessionId: "ordinary", ...scope });
  await write(unrelated.record.worktree, `${prefix}/context/${tool}.md`, append("New guidance"));
  await commitFiles(unrelated.record);
  expect(await edits.submit("unrelated-warning", "Unrelated edit", {}, {}, scope)).toMatchObject({ application: "rejected" });
  expect(t.approvals.at(-1)!.summary.filter(line => line.startsWith("上下文提醒："))).toEqual([]);
  const related = await checkoutEdit(edits, { name: "related-warning", purpose: "Change the warned entry", sessionId: "ordinary", ...scope });
  await write(related.record.worktree, `${prefix}/${warningPath}`, replacement("Still missing the variable"));
  await commitFiles(related.record);
  expect(await edits.submit("related-warning", "Related edit", {}, {}, scope)).toMatchObject({ application: "rejected" });
  expect(t.approvals.at(-1)!.summary.filter(line => line.startsWith("上下文提醒："))).toEqual([expect.stringContaining(`上下文提醒：${bundle}/${warningPath}：`)]);
  const clean = await checkoutEdit(edits, { name: "no-warning", purpose: "Restore the variable", sessionId: "ordinary", ...scope });
  await write(clean.record.worktree, `${prefix}/${warningPath}`, replacement("Hello {{name}}"));
  await commitFiles(clean.record);
  expect(await edits.submit("no-warning", "No warnings", {}, {}, scope)).toMatchObject({ application: "rejected" });
  expect(t.approvals.at(-1)!.summary).toEqual([`修改插件包 ${bundle}`, `覆盖文本 ${warnedId}`]);
}, 60_000);
