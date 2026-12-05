import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import type { MessageBlock } from "@actspace/shared";
import { BackgroundTaskLinkContext } from "../components/messages/BashRunBlock";
import { capabilitiesOf, type RunTarget } from "../target/run-target";
import { RunTargetContext } from "../target/run-target-context";
import { BackgroundNoticeRow, backgroundNoticeBody, backgroundNoticeLabel } from "../components/messages/BackgroundNoticeRow";
import { TurnView } from "../components/conversation/TurnView";

type Notice = Extract<MessageBlock, { kind: "background_notice" }>;
const notice = (partial: Partial<Notice>): Notice => ({ kind: "background_notice", id: "n", createdAt: "now", content: "", taskId: "child-1", taskKind: "subagent", title: "复核提交顺序", status: "completed", ...partial });

const done = [
  "<subagent_notification>", "<agent_id>child-1</agent_id>", "<description>复核提交顺序</description>", "<status>completed</status>",
  "<summary>复核了 prepare &amp; commit</summary>", "<transcript>/data/child-1/transcript.md</transcript>",
  "<closing_message>", "顺序没问题，`a &lt; b` 成立。", "</closing_message>", "</subagent_notification>",
].join("\n");

// 登记表发的新格式：结论保持原文（不转义）。
const taskDone = [
  "<task_notification>", "<task_id>child-1</task_id>", "<kind>agent</kind>", "<description>复核提交顺序</description>", "<status>completed</status>",
  "<summary>Subagent child-1 (复核提交顺序) completed.</summary>", "<transcript>/data/child-1/transcript.md</transcript>",
  "<closing_message>", "顺序没问题，`a &lt; b` 是字面量。", "</closing_message>", "</task_notification>",
].join("\n");

it("reads the registry's task_notification for a subagent, closing message kept as written", () => {
  expect(backgroundNoticeBody(notice({ content: taskDone }))).toBe("顺序没问题，`a &lt; b` 是字面量。");
  const stopped = taskDone.replace(/<closing_message>[\s\S]*<\/closing_message>/, "").replace("completed.</summary>", "was stopped.</summary>");
  expect(backgroundNoticeBody(notice({ content: stopped, status: "stopped" }))).toBe("Subagent child-1 (复核提交顺序) was stopped.");
  expect(backgroundNoticeLabel(notice({ status: "stopped" }))).toBe("子智能体 复核提交顺序 已停止");
});

it("labels subagent, agent message and Bash notices", () => {
  expect(backgroundNoticeLabel(notice({}))).toBe("子智能体 复核提交顺序 已完成");
  expect(backgroundNoticeLabel(notice({ status: "lost" }))).toBe("子智能体 复核提交顺序 中断（应用退出）");
  expect(backgroundNoticeLabel(notice({ taskKind: "agent_message", status: "message" }))).toBe("复核提交顺序 发来消息");
  expect(backgroundNoticeLabel(notice({ taskKind: "bash", title: "pnpm test" }))).toBe("后台任务 · Bash: pnpm test · 已完成");
});

it("labels the evaluation notice written into the engineer's session as 评估 <修改名>", () => {
  expect(backgroundNoticeLabel(notice({ taskKind: "evaluation", title: "评估 quiet-bash", status: "evaluation-worse" }))).toBe("评估 quiet-bash · 变差，已退回");
  expect(backgroundNoticeLabel(notice({ taskKind: "evaluation", title: "评估 quiet-bash", status: "other" }))).toBe("评估 quiet-bash");
  expect(backgroundNoticeBody(notice({ taskKind: "evaluation", content: "评估报告原文" }))).toBe("评估报告原文");
});

it("shows a subagent's conclusion, a message's body and a Bash notice as is", () => {
  expect(backgroundNoticeBody(notice({ content: done }))).toBe("顺序没问题，`a < b` 成立。");
  // 没有结论（或结论为空）时看 summary；结束前刚来过信时带上说明。
  const omitted = done.replace(/<closing_message>[\s\S]*<\/closing_message>/, "<note>It sent you a message just before finishing, so its closing message is omitted.</note>");
  expect(backgroundNoticeBody(notice({ content: omitted }))).toBe("复核了 prepare & commit\n\nIt sent you a message just before finishing, so its closing message is omitted.");
  expect(backgroundNoticeBody(notice({ content: done.replace("顺序没问题，`a &lt; b` 成立。", "(no closing message)") }))).toBe("复核了 prepare & commit");
  expect(backgroundNoticeBody(notice({ taskKind: "agent_message", content: '<agent_message from="child-1" relation="child">\n只改一处\n</agent_message>' }))).toBe("只改一处");
  const bash = "<task_notification>\n<task_id>bash_1</task_id>\n</task_notification>";
  expect(backgroundNoticeBody(notice({ taskKind: "bash", content: bash }))).toBe(bash);
});

it("expands to the conclusion and opens the subagent", () => {
  const open = vi.fn();
  render(<BackgroundNoticeRow message={notice({ content: done })} onOpenSubagent={open} />);
  expect(screen.queryByRole("button", { name: "打开子智能体" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: /子智能体 复核提交顺序 已完成/ }));
  expect(screen.getByText("顺序没问题，`a < b` 成立。")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "打开子智能体" }));
  expect(open).toHaveBeenCalledWith("child-1");
});

it("opens the subagent from a notice that starts a turn", () => {
  const open = vi.fn();
  render(<TurnView turn={{ id: "n", user: null, notice: notice({ content: done }), messages: [] }} isActive={false} sessionId="parent" setTurnElement={() => {}} onOpenSubagent={open} />);
  fireEvent.click(screen.getByRole("button", { name: /子智能体 复核提交顺序 已完成/ }));
  fireEvent.click(screen.getByRole("button", { name: "打开子智能体" }));
  expect(open).toHaveBeenCalledWith("child-1");
});

it("expands a remote session's Bash notice and opens that command in 后台任务; a local session has no such button", () => {
  const bash = notice({ taskKind: "bash", taskId: "bash_1", title: "sleep 90", content: "<task_notification>\n<task_id>bash_1</task_id>\n</task_notification>" });
  const open = vi.fn();
  const remote: RunTarget = { kind: "remote", hostId: "devbox", hostName: "开发机 devbox" };
  const { unmount } = render(<RunTargetContext.Provider value={{ target: remote, capabilities: capabilitiesOf(remote), locked: true, readiness: { state: "ready" } }}><BackgroundTaskLinkContext.Provider value={open}><BackgroundNoticeRow message={bash} /></BackgroundTaskLinkContext.Provider></RunTargetContext.Provider>);
  expect(screen.queryByRole("button", { name: "打开后台任务" })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: /后台任务 · Bash: sleep 90 · 已完成/ }));
  fireEvent.click(screen.getByRole("button", { name: "打开后台任务" }));
  expect(open).toHaveBeenCalledWith("bash_1");
  unmount();
  render(<BackgroundTaskLinkContext.Provider value={open}><BackgroundNoticeRow message={bash} /></BackgroundTaskLinkContext.Provider>);
  fireEvent.click(screen.getByRole("button", { name: /后台任务 · Bash/ }));
  expect(screen.queryByRole("button", { name: "打开后台任务" })).not.toBeInTheDocument();
});

const agentMail = `<agent_message from="后端" role="member">\n接口 &lt;定好了&gt;\n</agent_message>`;

it("shows a Space notice outside Space as one row: 「{发信人} 发来消息」, expanded to the unwrapped text", () => {
  const space = notice({ taskKind: "space", taskId: "space:m1", title: "09:12", status: "agent", content: agentMail });
  expect(backgroundNoticeLabel(space)).toBe("后端 发来消息");
  expect(backgroundNoticeBody(space)).toBe("接口 <定好了>");
  expect(backgroundNoticeLabel({ ...space, status: "external", content: "<external_event source=\"s\">\n你好\n</external_event>" })).toBe("外面来的消息");
  const onOpenSubagent = vi.fn();
  render(<BackgroundNoticeRow message={space} onOpenSubagent={onOpenSubagent} />);
  fireEvent.click(screen.getByRole("button", { name: /后端 发来消息/ }));
  expect(screen.getByText("接口 <定好了>")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "打开子智能体" })).toBeNull();
});
