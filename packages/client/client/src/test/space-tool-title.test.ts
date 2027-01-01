import { describe, expect, it } from "vitest";
import { toolPreview } from "../sessions/tool-card.js";

// 对话里 Space 工具的一行：动词 + 关键对象，不带原始参数和模型读的结果。
const LONG_DETAIL = `工作目录：/Users/x/project\n${"很长的任务说明。".repeat(400)}`;

function row(
  name: string,
  args: Record<string, unknown>,
  options: { readonly phase?: "running" | "finished"; readonly result?: Record<string, unknown>; readonly failed?: string; readonly names?: Record<string, string> } = {},
) {
  const data = {
    status: options.failed ? "failed" : "completed",
    summary: options.failed ?? name,
    modelOutput: [{ type: "text", text: options.failed ?? `{"task":{"detail":${JSON.stringify(LONG_DETAIL)}}}` }],
    ...(options.failed ? { failure: { message: options.failed } } : {}),
    ...(options.result ? { detail: [{ label: "result", value: options.result }] } : {}),
  } as never;
  const preview = toolPreview(name, undefined, data, { args } as never, undefined, "s", "run", options.phase ?? "finished", undefined, undefined, undefined, id => options.names?.[id]);
  if (preview.kind !== "generic") throw new Error(`expected generic, got ${preview.kind}`);
  return preview;
}

describe("Space tool rows", () => {
  it("assign_task: task id and assignee from the result, title only, no detail or JSON", () => {
    const preview = row("assign_task", { to: "Codex", title: "通读 actspace-agent 架构并输出架构说明", detail: LONG_DETAIL }, { result: { taskId: "T1", assignee: "Codex" } });
    expect(preview.title).toBe("派活 T1 给 Codex：通读 actspace-agent 架构并输出架构说明");
    expect(preview.content).toBe("");
  });

  it("assign_task: while running there is no task id yet; an agent id becomes its name", () => {
    expect(row("assign_task", { to: "agt_1", title: "写文档", detail: "x" }, { phase: "running", names: { agt_1: "文档整理" } }).title).toBe("派活给 文档整理：写文档");
  });

  it("assign_task: a long title is cut to one line", () => {
    const title = row("assign_task", { to: "A", title: `第一行${"长".repeat(100)}\n第二行`, detail: "x" }).title;
    expect(title.endsWith("…")).toBe(true);
    expect(title).not.toContain("第二行");
  });

  it("message_agents: recipients, at most three names", () => {
    expect(row("message_agents", { to: ["a1"], text: "很长" }, { names: { a1: "前端" } }).title).toBe("发消息给 前端");
    expect(row("message_agents", { to: ["甲", "乙", "丙", "丁"], text: "x" }).title).toBe("发消息给 甲、乙、丙 等 4 位");
    expect(row("message_agents", { text: "x" }).title).toBe("发消息");
  });

  it("add_member / suggest_keep", () => {
    expect(row("add_member", { agentId: "agt_9" }, { names: { agt_9: "测试" } }).title).toBe("拉入成员 测试");
    expect(row("add_member", { name: "文档整理", guidance: "..." }).title).toBe("新建成员 文档整理");
    expect(row("suggest_keep", { agentId: "agt_9" }, { names: { agt_9: "测试" } }).title).toBe("建议留下 测试");
  });

  it("board_read / board_update", () => {
    expect(row("board_read", {}).title).toBe("读看板");
    expect(row("board_read", { section: "tasks" }).title).toBe("读看板任务");
    expect(row("board_read", { section: "notices" }).title).toBe("读看板通知");
    expect(row("board_update", { op: "update_task", taskId: "T2", status: "in-progress", note: "x" }).title).toBe("更新任务 T2 → 进行中");
    expect(row("board_update", { op: "update_task", taskId: "T2", note: "x" }).title).toBe("更新任务 T2");
    expect(row("board_update", { op: "post_notice", text: "很长的通知" }).title).toBe("发看板通知");
    expect(row("board_update", { op: "withdraw_notice", noticeId: "N1" }).title).toBe("撤回通知 N1");
  });

  it("the task tree: planning, reading one part, moving, taking back, handing out a planned task", () => {
    expect(row("board_plan", { tasks: [{ title: "后端", detail: LONG_DETAIL }] }, { result: { count: 7 } }).title).toBe("计划 7 条任务");
    expect(row("board_plan", { parent: "T5", tasks: [] }, { result: { count: 2, parent: "T5" } }).title).toBe("在 T5 下计划 2 条任务");
    expect(row("board_plan", { tasks: [] }, { phase: "running" }).title).toBe("计划任务");
    expect(row("board_read", { under: "T4", depth: 2 }).title).toBe("读看板 T4 下的任务");
    expect(row("board_read", { taskId: "T6" }).title).toBe("读任务 T6");
    expect(row("board_update", { op: "update_task", taskId: "T6", parent: "T5" }).title).toBe("挪动任务 T6");
    expect(row("board_update", { op: "update_task", taskId: "T6", status: "planned" }).title).toBe("更新任务 T6 → 待派");
    // 派看板上已有的任务：参数里没有标题，从结果里读。
    expect(row("assign_task", { to: "Codex", taskId: "T6" }, { result: { taskId: "T6", title: "刷新令牌接口", assignee: "Codex" } }).title).toBe("派活 T6 给 Codex：刷新令牌接口");
  });

  it("reply_external / propose_subscription / session_history", () => {
    expect(row("reply_external", { eventId: "e1", text: "x" }).title).toBe("回复外部消息");
    expect(row("propose_subscription", { source: "github", name: "仓库动态", reason: "x" }).title).toBe("提议订阅 仓库动态");
    expect(row("propose_subscription", { source: "github", reason: "x" }).title).toBe("提议订阅 github");
    expect(row("session_history", { query: "x" }).title).toBe("查历史会话");
  });

  it("a failed call keeps the title and carries the reason as content", () => {
    const preview = row("assign_task", { to: "Codex", title: "写文档", detail: "x" }, { failed: "成员不在这个 Space 里" });
    expect(preview.title).toBe("派活给 Codex：写文档");
    expect(preview.content).toBe("成员不在这个 Space 里");
  });

  it("other tools are untouched", () => {
    expect(row("some_tool", { a: 1 }).title).toBe("some_tool");
  });
});
