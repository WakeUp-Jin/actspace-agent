import { existsSync, realpathSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { readApprovedState, writeApprovedState, } from "@actspace/boot";
import type { ApplyFailure, } from "@actspace/harness-control";
import {
  headOf,
  history,
  listEdits,
  readEdit,
  setProfileBundle,
  writeEdit,
  type EditRecord,
} from "@actspace/harness-repo";
import { afterEach, describe, expect, it } from "vitest";
import { clearRestartNotices, finishPendingEdit, HOST_EDIT_SESSION } from "../restart.js";
import { cleanTempDirs } from "./fixtures.js";
import { readToolDefinitions } from "../tool-drift.js";
import { addProbeTool, copyEdit, setup } from "./edits-fixture.js";

afterEach(cleanTempDirs);

const pluginFile = (record: EditRecord, path: string) =>
  join(record.worktree, "bundles/my-read/plugins/filesystem-read/src", path);

describe("PluginEdits", () => {
  it("submit runs all seven steps: commit, sync, check, approve, build, apply in place, merge", async () => {
    const t = await setup();
    const record = await copyEdit(t.edits, "my-read");
    const inside = join(realpathSync(record.worktree), "x.ts");
    expect(t.roots.has(inside, "delete", "session-1")).toBe(true);
    expect(t.roots.has(inside, "write", "session-2")).toBe(false);

    const result = await t.edits.submit("my-read", "改一行", { call: 1 });
    expect(result).toMatchObject({ application: "applied", effective: "next-step", purpose: record.purpose });
    expect(t.approvals).toHaveLength(1);
    expect(t.approvals[0]!.summary.join("\n")).toContain("替换内置插件 filesystem-read");

    expect(t.applied).toHaveLength(1);
    const { way, selection } = t.applied[0]!;
    expect(way).toBe("in-place");
    expect(selection.bundles["my-read"]).toMatch(/^sha256-/);
    expect(selection.harnessPatch?.operations).toEqual([
      expect.objectContaining({
        id: "my-read#1",
        kind: "replace",
        target: "filesystem-read",
        artifactId: selection.bundles["my-read"],
      }),
    ]);
    expect(t.harness.running()!.entries.find((entry) => entry.entryId === "filesystem-read")?.artifactId).toBe(
      selection.bundles["my-read"],
    );

    const main = await headOf(t.repo);
    expect(result.commit).toBe(main);
    expect((await readApprovedState(t.dataRoot)).approved).toMatchObject({
      commit: main,
      bundles: selection.bundles,
      harnessPatch: selection.harnessPatch,
    });
    expect((await history(t.home, 1)).commits[0]!.fields).toMatchObject({
      kind: "新增",
      bundle: "my-read",
      summary: "改一行",
      session: "session-1",
      verification: ["检查通过", "构建成功", "下一步生效"],
    });
    expect(await listEdits(t.dataRoot)).toEqual([]);
    expect(t.roots.has(inside, "write", "session-1")).toBe(false);
  }, 60_000);

  it("conflict: a second edit of the same lines after the first one merged", async () => {
    const t = await setup();
    await copyEdit(t.edits, "edit-a");
    const b = await copyEdit(t.edits, "edit-b");
    expect((await t.edits.submit("edit-a", "a", {})).application).toBe("applied");
    const result = await t.edits.submit("edit-b", "b", {});
    expect(result.application).toBe("conflict");
    expect(result.failures?.[0]?.stage).toBe("sync");
    expect(result.conflicts).toContain("bundles/my-read/plugins/filesystem-read/src/line-range.ts");
    expect((await readEdit(t.dataRoot, "edit-b"))?.failure?.stage).toBe("sync");
    expect(existsSync(b.worktree)).toBe(true);
  }, 60_000);

  it("check-failed: an import outside the shared modules stops before approval", async () => {
    const t = await setup();
    const record = await copyEdit(t.edits, "bad-import");
    await writeFile(
      pluginFile(record, "extra.ts"),
      `import pad from "left-pad";\nexport const padded = pad("a", 3);\n`,
    );
    const result = await t.edits.submit("bad-import", "加一个导入", {});
    expect(result.application).toBe("check-failed");
    expect(result.failures?.[0]).toMatchObject({ stage: "check", file: expect.stringContaining("extra.ts"), line: 1 });
    expect(t.approvals).toHaveLength(0);
    expect(await headOf(t.repo)).toBe(t.initial);
  }, 60_000);

  it("rejected: the user says no; nothing is built or applied and the edit stays", async () => {
    const t = await setup({ approve: async () => ({ approved: false, reason: "先别改读文件" }) });
    const record = await copyEdit(t.edits, "rejected");
    const result = await t.edits.submit("rejected", "改一行", {});
    expect(result).toMatchObject({ application: "rejected", purpose: record.purpose, nextStep: expect.stringContaining("先别改读文件") });
    expect(t.applied).toHaveLength(0);
    expect((await readEdit(t.dataRoot, "rejected"))?.status).toBe("editing");
    expect(existsSync(record.worktree)).toBe(true);
    expect(await headOf(t.repo)).toBe(t.initial);
  }, 60_000);

  it("a turn stopped while asking counts as rejected and says the edit can be submitted again", async () => {
    const t = await setup({ approve: async () => ({ approved: false, stopped: true }) });
    const record = await copyEdit(t.edits, "stopped");
    const result = await t.edits.submit("stopped", "改一行", {});
    expect(result).toEqual({
      application: "rejected",
      purpose: record.purpose,
      summary: expect.any(String),
      nextStep: "这一轮被停止了，修改还在，可以再次提交。",
    });
    expect(t.applied).toHaveLength(0);
    expect((await readEdit(t.dataRoot, "stopped"))?.status).toBe("editing");
  }, 60_000);

  it("build-failed: x.ts next to x.js cannot be built", async () => {
    const t = await setup();
    const record = await copyEdit(t.edits, "clash");
    await writeFile(pluginFile(record, "clash.ts"), "export const a = 1;\n");
    await writeFile(pluginFile(record, "clash.js"), "export const a = 1;\n");
    const result = await t.edits.submit("clash", "加两个文件", {});
    expect(result.application).toBe("build-failed");
    expect(result.failures?.[0]?.stage).toBe("build");
    expect(t.applied).toHaveLength(0);
    expect(await headOf(t.repo)).toBe(t.initial);
  }, 60_000);

  it("load-failed: the in-place apply fails; main and the approved state stay, the error is kept on the edit", async () => {
    const failure: ApplyFailure = {
      stage: "apply-in-place",
      pluginId: "custom.my-read",
      message: "custom.my-read apply failed: boom",
      stack: "Error: boom\n    at apply",
      judgement: "原地替换失败，已经换回旧版本。",
      nextStep: "按错误里的文件和插件改代码，再提交。",
    };
    const t = await setup({ failure });
    await copyEdit(t.edits, "boom");
    const result = await t.edits.submit("boom", "改一行", {});
    expect(result.application).toBe("load-failed");
    expect(result.failures?.[0]).toMatchObject({
      stage: "apply-in-place",
      pluginId: "custom.my-read",
      stack: expect.stringContaining("at apply"),
    });
    expect(await headOf(t.repo)).toBe(t.initial);
    expect((await readApprovedState(t.dataRoot)).approved).toBeUndefined();
    expect((await readEdit(t.dataRoot, "boom"))?.failure?.message).toContain("boom");
  }, 60_000);

  it("a changed tool definition without a new definitionVersion: the in-place apply is refused, the swap takes it at the next message", async () => {
    const inPlaceFailure: ApplyFailure = {
      stage: "apply-in-place",
      message: "failed to apply loader entry filesystem-read: Tool read_file@1 was published with two definition digests.",
      judgement: "原地替换失败，已经换回旧版本。",
      nextStep: "按错误里的文件和插件改代码，再提交。",
    };
    const t = await setup({ inPlaceFailure });
    await copyEdit(t.edits, "drift");
    const result = await t.edits.submit("drift", "改了工具说明", {});
    expect(result).toMatchObject({ application: "applied", effective: "next-message" });
    expect(result.nextStep).toContain("definitionVersion");
    expect(t.applied.map((item) => item.way)).toEqual(["in-place", "swap"]);
    expect((await readApprovedState(t.dataRoot)).approved?.commit).toBe(result.commit);
    expect((await history(t.home, 1)).commits[0]!.fields?.verification).toContain("下一条消息生效");
    expect(t.approvals).toHaveLength(1);
  }, 60_000);

  describe("tool definition drift, judged before approval", () => {
    /** The registry's memory for `probe_tool@1` as an earlier approved edit left it. */
    const earlier = async (description: string) => {
      const t = await setup();
      const record = await copyEdit(t.edits, "earlier");
      await addProbeTool(record, { description });
      const file = join(record.worktree, "bundles/my-read/plugins/filesystem-read/src/probe.ts");
      const { readFile } = await import("node:fs/promises");
      const [definition] = readToolDefinitions([{ path: "probe.ts", text: await readFile(file, "utf8") }]);
      return new Map([[`probe_tool@${definition!.definitionVersion}`, definition!.definitionDigest]]);
    };

    it("a changed definition under the same definitionVersion is next-message on the approval card and in the result, applied by a swap only", async () => {
      const digests = await earlier("探针");
      const t = await setup({ toolDigests: digests });
      const record = await copyEdit(t.edits, "drift-early");
      await addProbeTool(record, { description: "探针，说明改了" });
      const result = await t.edits.submit("drift-early", "改了工具说明", {});
      expect(t.approvals).toHaveLength(1);
      expect(t.approvals[0]!.effective).toBe("next-message");
      expect(t.approvals[0]!.summary.at(-1)).toMatch(/probe_tool.*definitionVersion.*下一条消息生效/);
      expect(result).toMatchObject({ application: "applied", effective: "next-message" });
      expect(result.nextStep).toContain("probe_tool");
      expect(t.applied.map((item) => item.way)).toEqual(["swap"]);
      const commit = (await history(t.home, 1)).commits[0]!;
      expect(commit.fields?.verification).toContain("下一条消息生效");
      expect(commit.fields?.changes).not.toContain("definitionVersion");
    }, 60_000);

    it("a raised definitionVersion, the same definition, or no known digests keep next-step", async () => {
      const digests = await earlier("探针");
      for (const [name, fields, known] of [
        ["bumped", { description: "探针，说明改了", definitionVersion: 2 }, digests],
        ["same", { description: "探针" }, digests],
        ["unknown", { description: "探针，说明改了" }, undefined],
      ] as const) {
        const t = await setup(known ? { toolDigests: known } : {});
        const record = await copyEdit(t.edits, `keep-${name}`);
        await addProbeTool(record, fields);
        const result = await t.edits.submit(`keep-${name}`, "改了", {});
        expect(result, name).toMatchObject({ application: "applied", effective: "next-step" });
        expect(t.approvals[0]!.effective, name).toBe("next-step");
        expect(t.applied.map((item) => item.way), name).toEqual(["in-place"]);
      }
    }, 120_000);
  });

  it("an in-place failure that is not about definitions stays load-failed and is not retried as a swap", async () => {
    const inPlaceFailure: ApplyFailure = { stage: "apply-in-place", message: "custom.my-read apply failed: boom", nextStep: "按错误改了再提交。" };
    const t = await setup({ inPlaceFailure });
    await copyEdit(t.edits, "boom2");
    expect((await t.edits.submit("boom2", "改一行", {})).application).toBe("load-failed");
    expect(t.applied.map((item) => item.way)).toEqual(["in-place"]);
  }, 60_000);

  it("refuses to submit while another edit waits for a restart", async () => {
    const t = await setup();
    await writeApprovedState(t.dataRoot, {
      schemaVersion: 1,
      fallbacks: [],
      pending: { commit: "c1", hostDigest: "h", bundles: {}, hostEntries: ["side-chat"], edit: "host-edit" },
    });
    await copyEdit(t.edits, "waiting");
    const result = await t.edits.submit("waiting", "改一行", {});
    expect(result.application).toBe("check-failed");
    expect(result.failures?.[0]?.judgement).toContain("有一个修改在等待重启：host-edit");
    expect(t.approvals).toHaveLength(0);
  }, 60_000);

  it("setBundleEnabled(false) on a bundle that replaced a built-in brings the built-in back, without asking", async () => {
    const t = await setup();
    await copyEdit(t.edits, "my-read");
    expect((await t.edits.submit("my-read", "改一行", {})).application).toBe("applied");

    const result = await t.edits.setBundleEnabled("my-read", false);
    expect(result).toMatchObject({ application: "applied", effective: "next-step" });
    expect(t.approvals).toHaveLength(1);
    expect(t.applied.at(-1)!.selection.harnessPatch).toBeUndefined();
    expect(t.harness.running()!.entries.find((entry) => entry.entryId === "filesystem-read")?.artifactId).toBe(
      "sha256-kernel",
    );
    expect((await history(t.home, 1)).commits[0]!.fields).toMatchObject({
      kind: "修改",
      bundle: "my-read",
      summary: "停用插件包 my-read",
      session: "host",
    });
    expect(await listEdits(t.dataRoot)).toEqual([]);

    expect(await t.edits.setBundleEnabled("my-read", false)).toMatchObject({
      application: "applied",
      nextStep: expect.stringContaining("已经是停用状态"),
    });
    expect(await listEdits(t.dataRoot)).toEqual([]);
  }, 60_000);

  it("discard keeps an archive and revokes the worktree; inspect reports commits on main that were not approved", async () => {
    const t = await setup();
    const record = await copyEdit(t.edits, "dropped");
    const inside = join(realpathSync(record.worktree), "x.ts");
    const discarded = await t.edits.discard("dropped", "不需要了");
    expect(discarded.archiveRef).toMatch(/^refs\/archive\/dropped-/);
    expect(t.roots.has(inside, "write", "session-1")).toBe(false);
    await expect(t.edits.submit("dropped", "x", {})).rejects.toThrow("没有名为 dropped 的修改");

    const runtime = async () => {
      const view = await t.edits.inspect({ query: "runtime" });
      if (view.query !== "runtime") throw new Error(view.query);
      return view;
    };
    expect((await runtime()).unapproved).toBeNull();
    await writeFile(join(t.repo, "note.md"), "手改\n");
    const { runGit } = await import("@actspace/harness-repo");
    await runGit(t.repo, ["add", "note.md"]);
    await runGit(t.repo, ["commit", "-m", "绕过流程"]);
    const overview = await runtime();
    expect(overview.unapproved?.commits).toEqual([expect.stringContaining("绕过流程")]);
  }, 60_000);
});

describe("restart edits", () => {
  async function restartEdit() {
    const t = await setup({ hostReadFile: true });
    await writeApprovedState(t.dataRoot, {
      schemaVersion: 1,
      fallbacks: [],
      approved: { commit: t.initial, hostDigest: "h", bundles: {}, hostEntries: [] },
    });
    const record = await copyEdit(t.edits, "host-read");
    const result = await t.edits.submit("host-read", "改一行", {});
    return { ...t, record, result };
  }

  it("a Host entry change is not applied: it waits in pending with the commit fields worked out at submit", async () => {
    const t = await restartEdit();
    expect(t.result).toMatchObject({
      application: "restart-required",
      effective: "restart",
      hostPlugins: ["filesystem-read"],
    });
    expect(t.applied).toHaveLength(0);
    expect(await headOf(t.repo)).toBe(t.initial);
    const state = await readApprovedState(t.dataRoot);
    expect(state.pending).toMatchObject({
      edit: "host-read",
      hostEntries: ["filesystem-read"],
      hostPatch: { operations: [expect.objectContaining({ kind: "replace", target: "filesystem-read" })] },
    });
    expect(state.approved?.commit).toBe(t.initial);
    expect(await readEdit(t.dataRoot, "host-read")).toMatchObject({
      status: "pending-restart",
      pendingMerge: {
        kind: "新增",
        bundle: "my-read",
        summary: "改一行",
        verification: ["检查通过", "构建成功", "重启后生效"],
      },
    });
  }, 60_000);

  it("finishPendingEdit ok: merges into main, promotes the selection to approved and lastGood, and queues a notice", async () => {
    const t = await restartEdit();
    const pending = (await readApprovedState(t.dataRoot)).pending!;
    const result = await finishPendingEdit(
      { home: t.home, dataRoot: t.dataRoot, now: () => new Date("2026-11-29T00:00:00Z") },
      { ok: true },
    );
    const main = await headOf(t.repo);
    expect(result).toEqual({ status: "applied", edit: "host-read", commit: main });
    expect(main).not.toBe(t.initial);
    const state = await readApprovedState(t.dataRoot);
    expect(state.pending).toBeUndefined();
    expect(state.trying).toBeUndefined();
    expect(state.approved).toMatchObject({ commit: main, bundles: pending.bundles, hostPatch: pending.hostPatch });
    expect(state.lastGood?.commit).toBe(main);
    expect(state.notices).toEqual([
      {
        at: "2026-11-29T00:00:00.000Z",
        edit: "host-read",
        sessionId: "session-1",
        status: "applied",
        text: expect.stringContaining("已经生效"),
      },
    ]);
    expect((await history(t.home, 1)).commits[0]!.fields).toMatchObject({
      kind: "新增",
      bundle: "my-read",
      summary: "改一行",
      verification: ["检查通过", "构建成功", "重启后生效", "重启后加载成功"],
    });
    expect(await listEdits(t.dataRoot)).toEqual([]);

    await clearRestartNotices(t.dataRoot, state.notices!);
    expect((await readApprovedState(t.dataRoot)).notices).toBeUndefined();
  }, 60_000);

  it("finishPendingEdit failed: records a host fallback, keeps approved and the worktree, marks the edit restart-failed", async () => {
    const t = await restartEdit();
    const pending = (await readApprovedState(t.dataRoot)).pending!;
    const error = new Error("custom.my-read apply failed: boom");
    const result = await finishPendingEdit(
      { home: t.home, dataRoot: t.dataRoot },
      { ok: false, error, pluginId: "custom.my-read" },
    );
    expect(result).toMatchObject({
      status: "restart-failed",
      edit: "host-read",
      failure: { stage: "restart-load", pluginId: "custom.my-read", message: error.message },
    });
    expect(await headOf(t.repo)).toBe(t.initial);
    const state = await readApprovedState(t.dataRoot);
    expect(state.pending).toBeUndefined();
    expect(state.approved?.commit).toBe(t.initial);
    expect(state.fallbacks).toEqual([
      expect.objectContaining({
        scope: "host",
        commit: pending.commit,
        failure: expect.objectContaining({ pluginId: "custom.my-read", message: error.message }),
      }),
    ]);
    expect(state.notices).toEqual([
      expect.objectContaining({
        edit: "host-read",
        sessionId: "session-1",
        status: "restart-failed",
        text: expect.stringContaining("boom"),
      }),
    ]);
    const record = await readEdit(t.dataRoot, "host-read");
    expect(record).toMatchObject({
      status: "restart-failed",
      failure: { stage: "restart-load", stack: expect.stringContaining("Error") },
    });
    expect(record?.pendingMerge).toBeUndefined();
    expect(existsSync(t.record.worktree)).toBe(true);
  }, 60_000);

  it("finishPendingEdit for an edit the Host opened itself (settings switch): no notice, no Session reads it", async () => {
    const t = await restartEdit();
    const record = (await readEdit(t.dataRoot, "host-read"))!;
    await writeEdit(t.dataRoot, { ...record, sessionId: HOST_EDIT_SESSION });
    const result = await finishPendingEdit({ home: t.home, dataRoot: t.dataRoot }, { ok: true });
    expect(result).toMatchObject({ status: "applied", edit: "host-read" });
    expect((await readApprovedState(t.dataRoot)).notices).toBeUndefined();
  }, 60_000);

  it("finishPendingEdit merge-failed: the main checkout has changes outside the flow; the edit goes back to editing and approved stays", async () => {
    const t = await restartEdit();
    await writeFile(join(t.repo, "dirty.md"), "没提交\n");
    const result = await finishPendingEdit({ home: t.home, dataRoot: t.dataRoot }, { ok: true });
    expect(result).toMatchObject({ status: "merge-failed", edit: "host-read" });
    const state = await readApprovedState(t.dataRoot);
    expect(state.pending).toBeUndefined();
    expect(state.approved?.commit).toBe(t.initial);
    expect(state.notices).toEqual([
      expect.objectContaining({ status: "merge-failed", text: expect.stringContaining("合并进 main 失败") }),
    ]);
    expect(await readEdit(t.dataRoot, "host-read")).toMatchObject({
      status: "editing",
      failure: { stage: "sync", message: expect.stringContaining("没提交的改动") },
    });
  }, 60_000);

  it("finishPendingEdit with nothing pending does nothing", async () => {
    const t = await setup();
    expect(await finishPendingEdit({ home: t.home, dataRoot: t.dataRoot }, { ok: true })).toEqual({ status: "none" });
  }, 60_000);
});

describe("untouched custom bundles stay out of an edit's timing and affected plugins", () => {
  const KERNEL_PLUGIN = (note: string) => `import { definePlugin } from "@actspace/plugin-sdk";\n// ${note}\nexport const apply = definePlugin(() => {});\n`;

  /** Approves a Host copy of read-file (bundle my-read) and a custom copy of the kernel entry tools-runtime (bundle my-kernel). */
  async function withHostAndKernelCopies() {
    const t = await setup({ hostReadFile: true });
    await writeApprovedState(t.dataRoot, { schemaVersion: 1, fallbacks: [], approved: { commit: t.initial, hostDigest: "h", bundles: {}, hostEntries: [] } });
    await copyEdit(t.edits, "host-read");
    expect((await t.edits.submit("host-read", "Host 复制", {})).application).toBe("restart-required");
    await finishPendingEdit({ home: t.home, dataRoot: t.dataRoot, now: () => new Date("2026-11-29T00:00:00Z") }, { ok: true });

    const { record } = await t.edits.start({ name: "kernel-copy", purpose: "复制内核插件", sessionId: "session-1" });
    const bundle = join(record.worktree, "bundles/my-kernel");
    await mkdir(join(bundle, "plugins/tools-runtime"), { recursive: true });
    await writeFile(join(bundle, "package.json"), JSON.stringify({ name: "my-kernel", version: "0.1.0", description: "内核插件的自写版本", type: "module" }));
    await writeFile(join(bundle, "patch.yml"), "- replace: { target: tools-runtime, plugin: ./plugins/tools-runtime }\n");
    await writeFile(join(bundle, "plugins/tools-runtime/manifest.json"), JSON.stringify({
      id: "custom.my-kernel.tools-runtime", title: "工具运行时", description: "自写版本", host: { required: [], optional: [] }, injects: [],
      contributions: { services: ["tools.runtime"], tools: [], events: [] },
    }));
    await writeFile(join(bundle, "plugins/tools-runtime/plugin.ts"), KERNEL_PLUGIN("first"));
    const profile = join(record.worktree, "harness.yml");
    await writeFile(profile, setProfileBundle(await readFile(profile, "utf8"), "my-kernel", true));
    const added = await t.edits.submit("kernel-copy", "内核复制", {});
    expect(added).toMatchObject({ application: "applied", effective: "next-message" });
    expect(t.approvals).toHaveLength(2);
    return t;
  }

  it("changing only the kernel copy is next-message and names only the kernel plugin", async () => {
    const t = await withHostAndKernelCopies();
    const { record } = await t.edits.start({ name: "kernel-boundary", purpose: "只改内核复制", sessionId: "session-1" });
    await writeFile(join(record.worktree, "bundles/my-kernel/plugins/tools-runtime/plugin.ts"), KERNEL_PLUGIN("second"));
    const result = await t.edits.submit("kernel-boundary", "只改内核", {});
    const review = t.approvals.at(-1)!;
    expect(review.files.map((file) => file.path)).toEqual(["bundles/my-kernel/plugins/tools-runtime/plugin.ts"]);
    expect(review).toMatchObject({ effective: "next-message", kernelPlugins: ["tools-runtime"], hostPlugins: [], hostCapabilities: [] });
    expect(result).toMatchObject({ application: "applied", effective: "next-message" });
  }, 120_000);

  it("changing the Host copy still needs a restart", async () => {
    const t = await withHostAndKernelCopies();
    const { record } = await t.edits.start({ name: "host-boundary", purpose: "改 Host 复制", sessionId: "session-1" });
    const file = join(record.worktree, "bundles/my-read/plugins/filesystem-read/src/line-range.ts");
    await writeFile(file, `// changed\n${await readFile(file, "utf8")}`);
    const result = await t.edits.submit("host-boundary", "改 Host", {});
    expect(t.approvals.at(-1)).toMatchObject({ effective: "restart", kernelPlugins: [], hostPlugins: ["filesystem-read"], hostCapabilities: ["filesystem.read"] });
    expect(result).toMatchObject({ application: "restart-required", effective: "restart" });
  }, 120_000);
});
