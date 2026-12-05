import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import type { MessageBlock } from "@actspace/shared";
import type { PluginEditReview, RuntimeSessionSnapshot, SessionEventEnvelopeV1 } from "@actspace/shared/runtime-v2";
import { projectChatSession } from "@actspace/client/sessions";
import { createEmptyStreamingState, type SessionRunState } from "@actspace/client/live";
import { ToolLogLine } from "../components/messages/ToolLogLine";
import { countDiff, describeResult, hasPluginCode, headlineText, keyFactText, parsePluginEditResult, pluginEditNoticeLabel, pluginEditOutcomes, sharedBundlePrefix } from "../components/messages/plugin-edit-model";
import { PluginEditOutcomeContext } from "../components/messages/plugin-edit-outcome-context";
import { createLiveRunStore } from "../session/live-runs/live-run-store";
import { LiveRunsProvider } from "../session/live-runs/live-runs-context";
import { setupBridge } from "./helpers/bridge";

type ToolBlock = Extract<MessageBlock, { kind: "tool" }>;

const DIFF = ["--- a/bundles/weather/plugins/weather/index.ts", "+++ b/bundles/weather/plugins/weather/index.ts", "@@ -1,2 +1,3 @@", " export const a = 1;", "-export const b = 2;", "+export const b = 3;", "+export const c = 4;"].join("\n");

function review(effective: PluginEditReview["effective"], extra: Partial<PluginEditReview> = {}): PluginEditReview {
  return {
    kind: "plugin-edit", edit: "weather-tool", purpose: "新增天气查询工具", summary: ["新增插件包 weather-tool", "新增工具 weather_lookup"], effective,
    changes: { tools: { added: ["weather_lookup"], changed: [], removed: [] }, builtins: { replaced: [], disabled: [] } },
    hostCapabilities: ["network", "process"], kernelPlugins: effective === "next-step" ? [] : ["context-engine"], hostPlugins: effective === "restart" ? ["side-chat"] : [],
    files: [
      { path: "bundles/weather/plugins/weather/index.ts", status: "added", baseline: "approved", diff: DIFF, truncated: false },
      { path: "bundles/weather/package.json", status: "modified", baseline: "builtin", diff: "+{}", truncated: true },
    ],
    ...extra,
  };
}

function pending(): ToolBlock {
  return { kind: "tool", id: "turn:r1:tool:c1", toolName: "plugin_edit_submit", title: "新增天气查询工具", content: "新增天气查询工具", createdAt: "2026-11-29T00:00:00.000Z", status: "pending", approvalRequestId: "req-1", approvalReason: "新增天气查询工具" };
}

function pendingInfo(value: PluginEditReview) {
  return { requestId: "req-1", toolName: "plugin_edit_submit", summary: value.purpose, reason: value.purpose, createdAt: 1, expiresAt: 2, review: value };
}

function resultBlock(application: string, effective?: string, id = "turn:r1:tool:c-result"): ToolBlock {
  const lines = [`application: ${application}`, ...(effective ? [`effective: ${effective}`] : []), "目的：新增天气查询工具", "提交：a1b2c3d", "改动：", "  新增插件包 weather-tool", "  新增工具 weather_lookup", "", "下一步：继续"];
  return { kind: "tool", id, title: `提交结果：${application}`, content: lines.join("\n"), createdAt: "2026-11-29T00:00:00.000Z" };
}

function withEditBlock(application: string, edit: string): ToolBlock {
  return { ...resultBlock(application, application === "restart-required" ? "restart" : "idle"), content: `修改名：${edit}\n${resultBlock(application, "idle").content}` };
}

function withBusySessions(count: number, children: ReactNode) {
  const store = createLiveRunStore();
  for (let index = 0; index < count; index++) {
    const run: SessionRunState = { sessionId: `s${index}`, agentRunId: `run-${index}`, state: createEmptyStreamingState(), userBlock: null, aborting: false };
    store.start(run);
  }
  return <LiveRunsProvider store={store}>{children}</LiveRunsProvider>;
}

describe("plugin edit approval card", () => {
  it.each([
    ["next-step", "要用 Host 能力 2 项"],
    ["idle", "要用 Host 能力 2 项 · 空闲后生效"],
    ["restart", "Host 插件 side-chat · 重启后生效"],
  ] as const)("shows one line for %s with the key fact, and keeps the details folded", async (effective, fact) => {
    setupBridge({ "approvals.listPending": vi.fn(async () => [pendingInfo(review(effective))]) });
    render(<ToolLogLine message={pending()} />);

    expect(await screen.findByText("weather-tool")).toBeVisible();
    expect(screen.getByRole("article")).toHaveAccessibleName("等待确认");
    expect(screen.getByText("新增工具 weather_lookup")).toBeVisible();
    expect(screen.getByText(fact)).toBeVisible();
    // 只有「查看改动」「拒绝」「批准」，没有「本会话允许」；细节和固定提示都收着。
    expect(screen.getByRole("button", { name: "批准" })).toBeVisible();
    expect(screen.getByRole("button", { name: "拒绝" })).toBeVisible();
    expect(screen.getByRole("button", { name: "查看改动" })).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("button", { name: /本会话允许/ })).toBeNull();
    expect(screen.queryByText("新增天气查询工具")).toBeNull();
    expect(screen.queryByText("这些代码会在应用进程里运行，没有隔离。")).toBeNull();
  });

  it("opens the details: purpose, facts, summary, files and the fixed warning", async () => {
    const user = userEvent.setup();
    setupBridge({ "approvals.listPending": vi.fn(async () => [pendingInfo(review("restart"))]) });
    render(<ToolLogLine message={pending()} />);

    await user.click(await screen.findByRole("button", { name: "查看改动" }));
    expect(screen.getByRole("button", { name: "收起" })).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("新增天气查询工具")).toBeVisible();
    expect(screen.getByText("重启后生效")).toBeVisible();
    expect(screen.getByText("context-engine")).toBeVisible();
    expect(screen.getByText("side-chat")).toBeVisible();
    expect(screen.getByText("network、process")).toBeVisible();
    expect(screen.getByText("新增插件包 weather-tool")).toBeVisible();
    expect(screen.getByText(/2 个文件/)).toBeVisible();
    expect(screen.getByText("这些代码会在应用进程里运行，没有隔离。")).toBeVisible();
  });

  it("leaves out empty fact rows", async () => {
    const user = userEvent.setup();
    setupBridge({ "approvals.listPending": vi.fn(async () => [pendingInfo(review("next-step", { hostCapabilities: [] }))]) });
    render(<ToolLogLine message={pending()} />);

    await user.click(await screen.findByRole("button", { name: "查看改动" }));
    expect(screen.getByText("下一步生效")).toBeVisible();
    expect(screen.queryByText("Host 能力")).toBeNull();
    expect(screen.queryByText("内核插件")).toBeNull();
    expect(screen.queryByText("Host 插件")).toBeNull();
  });

  it("falls back to the purpose without a review, with no details button", async () => {
    setupBridge({ "approvals.listPending": vi.fn(async () => []) });
    render(<ToolLogLine message={pending()} />);

    expect(await screen.findByText("新增天气查询工具")).toBeVisible();
    expect(screen.getByRole("button", { name: "批准" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "查看改动" })).toBeNull();
  });

  it("expands a file to its diff and marks truncated and built-in baselines", async () => {
    const user = userEvent.setup();
    setupBridge({ "approvals.listPending": vi.fn(async () => [pendingInfo(review("next-step"))]) });
    render(<ToolLogLine message={pending()} />);

    await user.click(await screen.findByRole("button", { name: "查看改动" }));
    expect(screen.getByText("内容过长，已截断")).toBeVisible();
    expect(screen.getByText("和内置的比较")).toBeVisible();
    expect(document.querySelector(".diff-line")).toBeNull();

    await user.click(screen.getByRole("button", { name: /index\.ts/ }));
    expect(screen.getByText("基准：已批准的提交")).toBeVisible();
    expect(document.querySelectorAll(".diff-line.is-add")).toHaveLength(2);
    expect(document.querySelectorAll(".diff-line.is-remove")).toHaveLength(1);
    // 文件头不当成增删行。
    expect(screen.getByText("+++ b/bundles/weather/plugins/weather/index.ts")).not.toHaveClass("is-add");
  });

  it("approves once", async () => {
    const user = userEvent.setup();
    const submit = vi.fn(async () => ({ ok: true }));
    setupBridge({ "approvals.listPending": vi.fn(async () => [pendingInfo(review("next-step"))]), "approvals.submit": submit });
    render(<ToolLogLine message={pending()} />);

    await user.click(await screen.findByRole("button", { name: "批准" }));
    await waitFor(() => expect(submit).toHaveBeenCalledWith({ requestId: "req-1", decision: "once" }));
    // 批准后收成一行，结果出来之前不声称已生效。
    expect(await screen.findByText("已批准")).toBeVisible();
    expect(screen.queryByRole("button", { name: "批准" })).toBeNull();
  });

  it("opens the reason box on reject and sends the reason to the Agent", async () => {
    const user = userEvent.setup();
    const submit = vi.fn(async () => ({ ok: true }));
    setupBridge({ "approvals.listPending": vi.fn(async () => [pendingInfo(review("next-step"))]), "approvals.submit": submit });
    render(<ToolLogLine message={pending()} />);

    await user.click(await screen.findByRole("button", { name: "拒绝" }));
    expect(screen.queryByRole("button", { name: "批准" })).toBeNull();
    await user.type(screen.getByRole("textbox", { name: "拒绝理由" }), "先别联网");
    await user.click(screen.getByRole("button", { name: "拒绝修改" }));
    await waitFor(() => expect(submit).toHaveBeenCalledWith({ requestId: "req-1", decision: "deny", reason: "先别联网" }));
    expect(await screen.findByText("已拒绝")).toBeVisible();
  });

  it("rejects without a reason and can cancel the reason box", async () => {
    const user = userEvent.setup();
    const submit = vi.fn(async () => ({ ok: true }));
    setupBridge({ "approvals.listPending": vi.fn(async () => [pendingInfo(review("next-step"))]), "approvals.submit": submit });
    render(<ToolLogLine message={pending()} />);

    await user.click(await screen.findByRole("button", { name: "拒绝" }));
    await user.click(screen.getByRole("button", { name: "取消" }));
    expect(screen.getByRole("button", { name: "批准" })).toBeVisible();
    await user.click(screen.getByRole("button", { name: "拒绝" }));
    await user.click(screen.getByRole("button", { name: "拒绝修改" }));
    await waitFor(() => expect(submit).toHaveBeenCalledWith({ requestId: "req-1", decision: "deny" }));
  });
});

describe("plugin edit result line", () => {
  it("collapses an applied edit to one line with its timing", () => {
    setupBridge();
    render(<ToolLogLine message={resultBlock("applied", "next-step")} />);
    expect(screen.getByText("修改插件")).toBeVisible();
    expect(screen.getByText("新增天气查询工具")).toBeVisible();
    expect(screen.getByText("已生效")).toBeVisible();
    expect(screen.getByText("下一步生效")).toBeVisible();
    expect(screen.queryByRole("button", { name: "立即重启" })).toBeNull();
  });

  it("reads the purpose from the result text, so a reloaded history still shows it", () => {
    setupBridge();
    render(<ToolLogLine message={resultBlock("applied", "next-step", "turn:r1:tool:c1")} />);
    expect(screen.getByText("新增天气查询工具")).toBeVisible();
    expect(screen.queryByText("新增插件包 weather-tool")).toBeNull();
    expect(screen.getByText("已生效")).toBeVisible();
  });

  it("falls back to a plain label when the result text has no purpose line", () => {
    setupBridge();
    render(<ToolLogLine message={{ ...resultBlock("applied", "next-step"), content: "application: applied\neffective: next-step\n\n下一步：继续" }} />);
    expect(screen.getByText("插件修改")).toBeVisible();
  });

  it("shows no timing for a rejected edit", () => {
    setupBridge();
    render(<ToolLogLine message={resultBlock("rejected")} />);
    expect(screen.getByText("拒绝修改插件")).toBeVisible();
    expect(screen.getByText("已拒绝")).toBeVisible();
    expect(screen.queryByText(/生效/)).toBeNull();
  });

  it("restarts right away when no session is running", async () => {
    const user = userEvent.setup();
    const relaunch = vi.fn(async () => undefined);
    setupBridge({ "app.relaunch": relaunch });
    render(<ToolLogLine message={resultBlock("restart-required", "restart")} />);

    expect(screen.getByText("等待重启")).toBeVisible();
    expect(screen.getByText("重启后生效")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "立即重启" }));
    await waitFor(() => expect(relaunch).toHaveBeenCalledTimes(1));
  });

  it("shows the restart card for the block a reloaded session really holds", async () => {
    // 真实会话里这个块是通用工具块：标题是工具名，没有 toolName，`提交结果：…` 是内容第一行（summary + modelOutput）。
    const user = userEvent.setup();
    const relaunch = vi.fn(async () => undefined);
    setupBridge({ "app.relaunch": relaunch });
    const content = ["提交结果：restart-required", "", "application: restart-required", "effective: restart", "目的：复制内置 Host 插件 side-chat", "改动：", "  启用插件包 w5-side-chat"].join("\n");
    render(<ToolLogLine message={{ kind: "tool", id: "turn:r1:tool:c2", title: "plugin_edit_submit", content, createdAt: "2026-11-29T00:00:00.000Z" }} />);

    expect(screen.getByText("复制内置 Host 插件 side-chat")).toBeVisible();
    expect(screen.getByText("等待重启")).toBeVisible();
    expect(screen.getByText("重启后生效")).toBeVisible();
    expect(screen.queryByText(/plugin_edit_submit/)).toBeNull();
    await user.click(screen.getByRole("button", { name: "立即重启" }));
    await waitFor(() => expect(relaunch).toHaveBeenCalledTimes(1));
  });

  it("asks first when sessions are running, and restarts only after the confirm", async () => {
    const user = userEvent.setup();
    const relaunch = vi.fn(async () => undefined);
    setupBridge({ "app.relaunch": relaunch });
    render(withBusySessions(2, <ToolLogLine message={resultBlock("restart-required", "restart")} />));

    await user.click(screen.getByRole("button", { name: "立即重启" }));
    expect(relaunch).not.toHaveBeenCalled();
    const dialog = await screen.findByRole("alertdialog");
    expect(within(dialog).getByText("有 2 个会话正在运行，重启会停止它们。")).toBeVisible();
    await user.click(within(dialog).getByRole("button", { name: "取消" }));
    expect(relaunch).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "立即重启" }));
    await user.click(await within(await screen.findByRole("alertdialog")).findByRole("button", { name: "重启" }));
    await waitFor(() => expect(relaunch).toHaveBeenCalledTimes(1));
  });

  it("shows an approved idle edit as waiting, with the restart button", async () => {
    const user = userEvent.setup();
    const relaunch = vi.fn(async () => undefined);
    setupBridge({ "app.relaunch": relaunch });
    render(<ToolLogLine message={resultBlock("pending-idle", "idle")} />);

    expect(screen.getByText("已批准")).toBeVisible();
    expect(screen.getByText("空闲后生效")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "立即重启" }));
    await waitFor(() => expect(relaunch).toHaveBeenCalledTimes(1));
  });

  it("reads an old record's next-message as idle: applied, with no timing to wait for", () => {
    setupBridge();
    render(<ToolLogLine message={resultBlock("applied", "next-message")} />);
    expect(screen.getByText("已生效")).toBeVisible();
    expect(screen.queryByText(/下一条消息/)).toBeNull();
    expect(screen.queryByText("空闲后生效")).toBeNull();
  });

  const withEdit = (application: string, effective: string): ToolBlock => ({ ...resultBlock(application, effective), content: `修改名：weather-tool\n${resultBlock(application, effective).content}` });
  const outcomes = (status: string, content = "") => new Map([["turn:r1:tool:c-result", { status, content }]]);

  it("turns a waiting card into 已生效 once the result notice is in the session", () => {
    setupBridge();
    render(<PluginEditOutcomeContext.Provider value={outcomes("applied", "修改 weather-tool 已经生效")}><ToolLogLine message={withEdit("pending-idle", "idle")} /></PluginEditOutcomeContext.Provider>);
    expect(screen.getByText("已生效")).toBeVisible();
    expect(screen.queryByText("已批准")).toBeNull();
    expect(screen.queryByRole("button", { name: "立即重启" })).toBeNull();
  });

  it("shows 未生效 · 加载失败 with the error folded until opened", async () => {
    const user = userEvent.setup();
    setupBridge();
    render(<PluginEditOutcomeContext.Provider value={outcomes("apply-failed", "修改 weather-tool 没能加载。错误：TypeError: boom")}><ToolLogLine message={withEdit("pending-idle", "idle")} /></PluginEditOutcomeContext.Provider>);
    expect(screen.getByText("未生效")).toBeVisible();
    expect(screen.getByText("加载失败")).toBeVisible();
    expect(screen.queryByText(/TypeError: boom/)).toBeNull();
    await user.click(screen.getByRole("button", { name: "展开看错误" }));
    expect(screen.getByText(/TypeError: boom/)).toBeVisible();
    await user.click(screen.getByRole("button", { name: "收起错误" }));
    expect(screen.queryByText(/TypeError: boom/)).toBeNull();
  });

  it("names a merge failure separately and treats restart-failed like a load failure", () => {
    expect(describeResult({ application: "pending-idle" }, { status: "merge-failed", content: "x" })).toMatchObject({ result: "未生效", timing: "合并失败" });
    expect(describeResult({ application: "restart-required" }, { status: "restart-failed", content: "x" })).toMatchObject({ result: "未生效", timing: "加载失败", detail: "x" });
    expect(describeResult({ application: "restart-required" }, { status: "applied", content: "" })).toMatchObject({ result: "已生效", restart: false });
  });

  it("shows 未生效 · 加载失败 when the submit itself came back with a load failure", () => {
    setupBridge();
    const content = ["application: load-failed", "effective: idle", "目的：新增天气查询工具", "", "失败 1 条：", "1. 阶段：apply", "   消息：TypeError: boom"].join("\n");
    render(<ToolLogLine message={{ ...resultBlock("load-failed"), content }} />);
    expect(screen.getByText("未生效")).toBeVisible();
    expect(screen.getByText("加载失败")).toBeVisible();
    expect(screen.getByRole("button", { name: "展开看错误" })).toBeVisible();
  });

  it("leaves an ordinary tool row alone", () => {
    setupBridge();
    render(<ToolLogLine message={{ kind: "tool", id: "t", title: "读取 a.txt", content: "ok", createdAt: "2026-11-29T00:00:00.000Z" }} />);
    expect(screen.getByText("读取 a.txt: ok")).toBeVisible();
  });
});

describe("plugin edit model", () => {
  const base = { summary: ["启用插件包 date-diff：日期相差天数"], effective: "next-step" as const, hostPlugins: [], hostCapabilities: [], kernelPlugins: [] };
  const changes = (tools: Partial<{ added: string[]; changed: string[]; removed: string[] }> = {}, builtins: Partial<{ replaced: string[]; disabled: string[] }> = {}) => ({
    tools: { added: [], changed: [], removed: [], ...tools }, builtins: { replaced: [], disabled: [], ...builtins },
  });

  it("builds the headline from tool changes, then the first summary line, then a plain label", () => {
    expect(headlineText({ ...base, changes: changes({ added: ["a", "b"], removed: ["c"] }) })).toBe("新增工具 a、b，去掉工具 c");
    expect(headlineText({ ...base, changes: changes({ changed: ["bash"] }) })).toBe("修改工具 bash");
    expect(headlineText({ ...base, changes: changes() })).toBe("启用插件包 date-diff");
    expect(headlineText(base)).toBe("启用插件包 date-diff");
    expect(headlineText({ summary: [] })).toBe("插件修改");
  });

  it("picks the first key fact and appends the timing unless it is the next step", () => {
    expect(keyFactText(base)).toBeNull();
    expect(keyFactText({ ...base, effective: "idle" })).toBe("空闲后生效");
    expect(keyFactText({ ...base, changes: changes({}, { replaced: ["shell"] }), effective: "idle" })).toBe("替换内置 shell · 空闲后生效");
    expect(keyFactText({ ...base, changes: changes({}, { disabled: ["a", "b"] }) })).toBe("停用内置插件 2 个");
    expect(keyFactText({ ...base, kernelPlugins: ["context-engine"], changes: changes({}, { replaced: ["shell"] }), effective: "idle" })).toBe("改内核插件 context-engine · 空闲后生效");
    expect(keyFactText({ ...base, hostCapabilities: ["process"], kernelPlugins: ["k"] })).toBe("要用 Host 能力 process");
    expect(keyFactText({ ...base, hostPlugins: ["audit-log"], hostCapabilities: ["fs"], effective: "restart" })).toBe("Host 插件 audit-log · 重启后生效");
  });

  it("finds the one bundle prefix the files share, ignoring top-level files", () => {
    expect(sharedBundlePrefix([{ path: "bundles/a/patch.yml" }, { path: "bundles/a/plugins/x/plugin.ts" }, { path: "harness.yml" }])).toBe("bundles/a/");
    expect(sharedBundlePrefix([{ path: "bundles/a/patch.yml" }, { path: "bundles/b/patch.yml" }])).toBeNull();
    expect(sharedBundlePrefix([{ path: "harness.yml" }])).toBeNull();
  });

  it("counts added and removed lines without the file headers", () => {
    expect(countDiff(DIFF)).toEqual({ added: 2, removed: 1 });
  });

  it("reads the application and timing out of the result text", () => {
    expect(parsePluginEditResult(resultBlock("restart-required", "restart"))).toEqual({ application: "restart-required", effective: "restart", purpose: "新增天气查询工具" });
    expect(parsePluginEditResult({ title: "读文件", content: "application: x" })).toBeNull();
    expect(parsePluginEditResult({ title: "x", content: "application: applied", toolName: "plugin_edit_submit" })?.application).toBe("applied");
    expect(parsePluginEditResult({ title: "plugin_edit_submit", content: "提交结果：applied\n\napplication: applied\neffective: next-message" })).toEqual({ application: "applied", effective: "idle" });
    expect(parsePluginEditResult({ title: "plugin_edit_start", content: "提交结果说明\napplication: applied" })).toBeNull();
  });

  it("matches each result notice to the latest waiting card of the same edit, by order", () => {
    const card = (id: string, application: string, edit: string): MessageBlock => ({ ...withEditBlock(application, edit), id });
    const notice = (taskId: string, status: string): MessageBlock => ({ kind: "background_notice", id: `n-${taskId}-${status}`, content: `text ${status}`, createdAt: "2026-11-29T00:00:00.000Z", taskId, taskKind: "plugin-edit", title: `插件修改 ${taskId}`, status });
    const result = pluginEditOutcomes([
      card("c1", "pending-idle", "a"), notice("a", "apply-failed"),
      card("c2", "pending-idle", "a"), card("c3", "restart-required", "b"),
      notice("b", "applied"), notice("a", "applied"), notice("zzz", "applied"),
    ]);
    expect(Object.fromEntries(result)).toEqual({
      c1: { status: "apply-failed", content: "text apply-failed" },
      c2: { status: "applied", content: "text applied" },
      c3: { status: "applied", content: "text applied" },
    });
  });

  it("turns the card into its final state from a notice that is only enqueued, live and from history, with one row after the claim", () => {
    const snapshot = { kind: "session-snapshot", schemaVersion: 1, sessionId: "s", createdAt: "2026-12-01T00:00:00.000Z", updatedAt: "2026-12-01T00:00:00.000Z", workspaceRoot: null, throughJournalSeq: 9, permissionMode: "default", accessState: "read-write", agentForm: "agent", metadata: { title: null, pinned: false, archived: false }, messages: [{ kind: "user", messageId: "m1", content: "" }], tools: [], pendingInbox: [], todos: [], delegations: [], usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, totalTokens: 0, costUsd: null }, activity: { turnCount: 1, completedTurnCount: 1, stepCount: 0, activeTurnId: null, activeStepId: null, compactionCount: 0, activeCompactionId: null, lastCompactionSummary: null, timing: { llmMs: 0, ttftMs: 0, ttftSteps: 0, decodeMs: 0, decodeTokens: 0 } }, lineage: null } as unknown as RuntimeSessionSnapshot;
    const data = { messageId: "m1", target: "next-step", source: "task_notification", content: "修改 weather-tool 没能加载，已经换回旧版本。错误：boom", notice: { taskId: "weather-tool", kind: "plugin-edit", title: "插件修改 weather-tool", status: "apply-failed" } };
    const envelope = (seq: number, operation: string, surface: SessionEventEnvelopeV1["surface"]): SessionEventEnvelopeV1 => ({ recordKind: "event", seq, type: "agent/inbox/spliced", eventVersion: 1, criticality: "required", time: "2026-12-01T00:00:00.000Z", source: { ownerPluginId: "@actspace/core" }, data: { ...data, operation }, surface, provenance: { sourceEventSeqs: [], contributorIds: [], runtimeSelectionSeq: null } });
    const outcomeAfter = (journal: SessionEventEnvelopeV1[]) => {
      const notices = projectChatSession(snapshot, journal, "/w").messageBlocks ?? [];
      expect(notices.filter((block) => block.kind === "background_notice")).toHaveLength(1);
      return pluginEditOutcomes([{ ...withEditBlock("pending-idle", "weather-tool"), id: "card" }, ...notices]).get("card");
    };
    const expected = { status: "apply-failed", content: data.content };
    expect(outcomeAfter([envelope(1, "enqueue", null)])).toEqual(expected);
    expect(outcomeAfter([envelope(1, "enqueue", null), envelope(2, "claim", { kind: "append" })])).toEqual(expected);
  });

  it("labels the result notice row", () => {
    expect(pluginEditNoticeLabel({ title: "插件修改 a", status: "applied" })).toBe("插件修改 a 已生效");
    expect(pluginEditNoticeLabel({ title: "插件修改 a", status: "apply-failed" })).toBe("插件修改 a 未生效 · 加载失败");
    expect(pluginEditNoticeLabel({ title: "插件修改 a", status: "merge-failed" })).toBe("插件修改 a 未生效 · 合并失败");
  });

  it("describes failures as not in effect, without a timing", () => {
    expect(describeResult({ application: "build-failed" })).toMatchObject({ result: "未生效", tone: "failed", restart: false });
    expect(describeResult({ application: "build-failed" }).timing).toBeUndefined();
  });
  describe("上下文改动", () => {
    const entry = (patch: Record<string, unknown> = {}) => ({ entryId: "tool/read_file/description", mode: "append" as const, defaultText: "读取文件。", finalText: "读取文件。\n大文件先分段读。", diff: "", residentDelta: 8, ...patch });
    const contextReview = (context: ReturnType<typeof entry>[], files: PluginEditReview["files"] = []) => review("next-step", {
      edit: "read-hints", purpose: "补分段读的说明", summary: ["修改文本"], hostCapabilities: [], files,
      changes: { tools: { added: [], changed: [], removed: [] }, builtins: { replaced: [], disabled: [] }, context },
    });

    it("writes one line for one entry and an N-count for several", () => {
      const base = { summary: [] as string[] };
      const none = { tools: { added: [], changed: [], removed: [] }, builtins: { replaced: [], disabled: [] } };
      expect(headlineText({ ...base, changes: { ...none, context: [entry()] } })).toBe("追加文本 tool/read_file/description");
      expect(headlineText({ ...base, changes: { ...none, context: [entry(), entry({ entryId: "tool/grep/description" })] } })).toBe("追加文本 tool/read_file/description 等 2 个");
      expect(headlineText({ ...base, changes: { tools: { added: ["date_diff"], changed: [], removed: [] }, builtins: none.builtins, context: [entry()] } })).toBe("新增工具 date_diff，追加文本 tool/read_file/description");
    });

    it("shows the resident change and expands an entry to a line diff that only marks the added line", async () => {
      const user = userEvent.setup();
      setupBridge({ "approvals.listPending": vi.fn(async () => [pendingInfo(contextReview([entry()]))]) });
      render(<ToolLogLine message={pending()} />);

      await user.click(await screen.findByRole("button", { name: "查看改动" }));
      const group = await screen.findByTestId("context-changes");
      expect(within(group).getByText("1 个文本条目")).toBeVisible();
      expect(screen.getByText("+8 字符")).toBeVisible();
      expect(within(group).getByText("追加")).toBeVisible();
      expect(document.querySelector(".diff-line")).toBeNull();

      await user.click(within(group).getByRole("button", { name: /tool\/read_file\/description/ }));
      expect(document.querySelectorAll(".diff-line.is-add")).toHaveLength(1);
      expect(document.querySelectorAll(".diff-line.is-remove")).toHaveLength(0);
      // 没有别的文件，就不显示空的文件清单。
      expect(screen.queryByText(/个文件/)).toBeNull();
    });

    it("keeps non-context files in the file list and leaves the context files out of it", async () => {
      const user = userEvent.setup();
      const files = [
        { path: "bundles/kit/context/tool/read_file/description.md", status: "added" as const, baseline: "approved" as const, diff: "+x", truncated: false },
        { path: "bundles/kit/plugins/kit/index.ts", status: "added" as const, baseline: "approved" as const, diff: "+y", truncated: false },
      ];
      setupBridge({ "approvals.listPending": vi.fn(async () => [pendingInfo(contextReview([entry()], files))]) });
      render(<ToolLogLine message={pending()} />);

      await user.click(await screen.findByRole("button", { name: "查看改动" }));
      expect(await screen.findByText("1 个文件", { exact: false })).toBeVisible();
      expect(screen.queryByRole("button", { name: /description\.md/ })).toBeNull();
      expect(screen.getByRole("button", { name: /index\.ts/ })).toBeVisible();
    });

    it.each(["harness.yml", "agents/agt-test/harness.yml"])("leaves out the no-isolation line for a text-only package enabled by %s, and keeps it once there is plugin code", async (profile) => {
      const user = userEvent.setup();
      const file = (path: string) => ({ path, status: "added" as const, baseline: "approved" as const, diff: "+x", truncated: false });
      const textOnly = [file(profile), file("bundles/kit/package.json"), file("bundles/kit/patch.yml"), file("bundles/kit/context/system.md")];
      expect(hasPluginCode(textOnly)).toBe(false);
      expect(hasPluginCode([...textOnly, file("bundles/kit/plugins/kit/index.ts")])).toBe(true);
      expect(hasPluginCode([file("bundles/kit/context/skills/check/check.js")])).toBe(false);
      expect(hasPluginCode([])).toBe(false);

      setupBridge({ "approvals.listPending": vi.fn(async () => [pendingInfo(contextReview([entry()], textOnly))]) });
      render(<ToolLogLine message={pending()} />);
      await user.click(await screen.findByRole("button", { name: "查看改动" }));
      expect(await screen.findByTestId("context-changes")).toBeVisible();
      expect(screen.queryByText("这些代码会在应用进程里运行，没有隔离。")).toBeNull();
    });

    it("classifies Agent context files as texts without exempting neighboring code paths", async () => {
      const user = userEvent.setup();
      const file = (path: string) => ({ path, status: "modified" as const, baseline: "approved" as const, diff: "+x", truncated: false });
      const texts = [file("agents/agt-test/harness.yml"), file("agents/agt-test/context/system.md"), file("agents/agt-test/context/skills/check/check.js")];
      expect(hasPluginCode(texts)).toBe(false);
      for (const path of ["agents/agt-test/plugins/kit/index.ts", "agents/agt-test/harness.yml.ts", "agents/agt-test/context-loader.ts", "agents/agt-test/other/harness.yml", "bundles/kit/index.ts"]) {
        expect(hasPluginCode([...texts, file(path)])).toBe(true);
      }
      setupBridge({ "approvals.listPending": vi.fn(async () => [pendingInfo(contextReview([entry()], texts))]) });
      render(<ToolLogLine message={pending()} />);
      await user.click(await screen.findByRole("button", { name: "查看改动" }));
      expect(await screen.findByTestId("context-changes")).toBeVisible();
      expect(screen.queryByText("这些代码会在应用进程里运行，没有隔离。")).toBeNull();
    });

    it("shows the resident row as unchanged when the changes cancel out", async () => {
      const user = userEvent.setup();
      setupBridge({ "approvals.listPending": vi.fn(async () => [pendingInfo(contextReview([entry({ residentDelta: 5 }), entry({ entryId: "system/core/identity", mode: "replace", residentDelta: -5 })]))]) });
      render(<ToolLogLine message={pending()} />);

      await user.click(await screen.findByRole("button", { name: "查看改动" }));
      expect(screen.getByText("不变")).toBeVisible();
      expect(screen.getByText("2 个文本条目")).toBeVisible();
    });
  });
});
