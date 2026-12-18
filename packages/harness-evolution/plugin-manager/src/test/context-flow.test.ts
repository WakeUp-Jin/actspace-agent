import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { currentHarnessCommit, readApprovedState } from "@actspace/boot";
import { verifyPluginArtifact } from "@actspace/cordis-adapter";
import { history } from "@actspace/harness-repo";
import { loadArtifact } from "@actspace/harness-control";
import { checkoutEdit, commitFiles, setup, copyEdit } from "./edits-fixture.js";
import { cleanTempDirs } from "./fixtures.js";

afterEach(cleanTempDirs);
async function write(root: string, path: string, text: string | Uint8Array) {
  await mkdir(dirname(join(root, path)), { recursive: true }); await writeFile(join(root, path), text);
}
async function contextEdit(t: Awaited<ReturnType<typeof setup>>, name = "texts") {
  const { record } = await checkoutEdit(t.edits, { name, purpose: "增加只读检查提示", sessionId: "session-1" });
  await write(record.worktree, "harness.yml", "bundles:\n  - texts\noverrides: []\n");
  await write(record.worktree, "bundles/texts/package.json", JSON.stringify({ name: "texts", version: "1", type: "module", description: "texts" }));
  await write(record.worktree, "bundles/texts/patch.yml", "[]\n");
  await write(record.worktree, "bundles/texts/context/system.md", "---\nmode: append\n---\n先执行只读检查。\n");
  return record;
}

it("submits a pure context bundle, builds raw data, applies at idle and merges; disabling removes its config", async () => {
  const t = await setup(); const record = await contextEdit(t);
  const asset = Buffer.from([0, 255, 10, 13]);
  await write(record.worktree, "bundles/texts/context/skills/check/SKILL.md", "---\nname: check\ndescription: Check first\n---\nRun check.js\n");
  await write(record.worktree, "bundles/texts/context/skills/check/check.js", 'const pkg = "not-shared"; require(pkg); eval("1");\n');
  await write(record.worktree, "bundles/texts/context/skills/check/types.d.ts", "not valid typescript }\n");
  await write(record.worktree, "bundles/texts/context/skills/check/data.bin", asset);
  await commitFiles(record);
  const submitted = await t.edits.submit("texts", "追加检查提示", {});
  expect(submitted).toMatchObject({ application: "applied", effective: "idle" });
  // Only the Host-owned bundle list of `context-files` changed: no kernel code, so the review names no kernel plugin, but the timing stays idle.
  expect(t.approvals.at(-1)).toMatchObject({ effective: "idle", kernelPlugins: [], hostPlugins: [] });
  const state = await readApprovedState(t.dataRoot);
  expect(state.pending).toBeUndefined(); expect(state.approved?.bundles.texts).toBeTruthy();
  const artifact = await loadArtifact(join(t.dataRoot, "artifacts"), state.approved!.bundles.texts!);
  await expect(verifyPluginArtifact(artifact)).resolves.toBeDefined();
  expect(await readFile(join(artifact.root, "context/skills/check/data.bin"))).toEqual(asset);
  expect(await readFile(join(artifact.root, "context/skills/check/check.js"), "utf8")).toContain('require(pkg)');
  expect(await readFile(join(artifact.root, "source/context/skills/check/types.d.ts"), "utf8")).toBe("not valid typescript }\n");
  const commit = (await history(t.dataRoot)).commits[0]!;
  expect(commit.kinds).toEqual(["context"]);
  expect(commit.fields).toMatchObject({ rationale: "用户要求：增加只读检查提示", evaluation: "未评估：主动修改，用户当场验证", changes: expect.arrayContaining(["追加文本 system/bundle/texts"]) });
  expect(currentHarnessCommit(t.dataRoot)).toBe(commit.commit);
  // Selection survives a process restart: it references the context-only artifact and no custom behavior.
  expect(state.approved?.harnessPatch?.operations).toContainEqual(expect.objectContaining({ id: "context-files#host", config: { bundles: [{ name: "texts", artifactId: artifact.artifactId }] } }));
  const stop = await checkoutEdit(t.edits, { name: "disable-texts", purpose: "停用提示", sessionId: "session-1" });
  await write(stop.record.worktree, "harness.yml", "bundles: []\noverrides: []\n");
  await commitFiles(stop.record);
  expect(await t.edits.submit("disable-texts", "停用提示", {})).toMatchObject({ effective: "idle" });
  expect((await readApprovedState(t.dataRoot)).approved?.bundles).toEqual({});
  expect((await readApprovedState(t.dataRoot)).approved?.harnessPatch?.operations ?? []).toEqual([]);
}, 60_000);

it("a tool-only edit keeps next-step timing", async () => {
  const t = await setup(); await copyEdit(t.edits, "tool-only");
  expect(await t.edits.submit("tool-only", "改工具", {})).toMatchObject({ application: "applied", effective: "next-step" });
}, 60_000);

it("mixed tool and context edits run both checks and use idle timing", async () => {
  const t = await setup(); const record = await copyEdit(t.edits, "mixed");
  await write(record.worktree, "bundles/my-read/context/system.md", "---\nmode: append\n---\ncheck\n");
  const code = "bundles/my-read/plugins/filesystem-read/src/line-range.ts";
  const original = await readFile(join(record.worktree, code), "utf8");
  await write(record.worktree, code, `${original}\nconst invalid: number = "text";\n`);
  await commitFiles(record);
  expect(await t.edits.submit("mixed", "两种修改", {})).toMatchObject({ application: "check-failed", failures: expect.arrayContaining([expect.objectContaining({ message: expect.stringContaining("TS2322") })]) });
  await write(record.worktree, code, original);
  await commitFiles(record);
  expect(await t.edits.submit("mixed", "两种修改", {})).toMatchObject({ effective: "idle" });
  const next = await checkoutEdit(t.edits, { name: "tool-in-context-bundle", purpose: "只改代码", sessionId: "session-1" });
  await write(next.record.worktree, code, `${await readFile(join(next.record.worktree, code), "utf8")}\n// only code\n`);
  await commitFiles(next.record);
  expect(await t.edits.submit("tool-in-context-bundle", "只改代码", {})).toMatchObject({ effective: "next-step" });
}, 60_000);
