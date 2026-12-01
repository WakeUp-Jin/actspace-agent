import type { PendingApprovalInfo } from "@actspace/shared";
import type { PluginEditReview, PluginEditReviewFile } from "@actspace/shared/runtime-v2";
import type { MockClock } from "../clock";
import type { MockHandlers } from "../handlers";
import { appendMockMessage, type MockDb, type MockSession } from "../mock-db";
import { lastRunId, seedSession } from "./seed";

/**
 * 插件修改审批：三个会话各停在一次 `plugin_edit_submit` 的审批上——自写新插件（下一步生效）、替换内置插件（空闲后生效）、
 * 新增 Host 插件（重启后生效）。演示一行卡的「做什么」和行尾关键事实，「查看改动」展开细节。
 * 另有三个会话是批准之后的样子：空闲后生效的修改还在等（已批准 · 空闲后生效）、换好了（已生效）、换的时候出错（未生效 · 加载失败，
 * 展开看错误）；后两个的结果来自下一轮开头领取的收件箱通知（`kind: "plugin-edit"`）。
 */
export function pluginEditScenario({ db }: MockClock): MockHandlers | void {
  const cases: { title: string; ask: string; review: PluginEditReview }[] = [
    { title: "日期相差天数工具", ask: "写一个插件，给我一个算两个日期相差几天的工具。", review: CUSTOM },
    { title: "精简 bash 输出", ask: "bash 输出太长了，超过 200 行只留首尾各 50 行。", review: BUILTIN },
    { title: "命令审计日志", ask: "每条 bash 命令执行前记一行日志到 ~/.actspace/audit.log。", review: HOST },
  ];
  cases.forEach(({ title, ask, review }, index) => {
    const session = seedSession(db, { title, minutesAgo: 2 + index, turns: [[ask, null]] });
    const request: PendingApprovalInfo = {
      requestId: `mock-plugin-edit-${index + 1}`,
      toolName: "plugin_edit_submit",
      summary: review.purpose,
      reason: review.purpose,
      createdAt: Date.now(),
      expiresAt: Date.now() + 24 * 60 * 60_000,
      review,
      recovery: {
        agentRunId: lastRunId(session),
        toolCallId: `mock-plugin-edit-call-${index + 1}`,
        preview: { kind: "generic", title: review.purpose, content: review.purpose },
      },
    };
    db.pendingApprovals.set(session.id, [request]);
  });
  seedApproved(db, "批准后还在等", "把 bash 输出超过 200 行的部分收起来。", BUILTIN, null);
  seedApproved(db, "批准后已生效", "把 bash 输出超过 200 行的部分收起来。", BUILTIN, { status: "applied", text: "修改 quiet-bash 已经生效，并合并进 main（提交 9c41e07a2b3d）。" });
  seedApproved(db, "批准后没换成", "把 bash 输出超过 200 行的部分收起来。", BUILTIN, {
    status: "apply-failed",
    text: "修改 quiet-bash 没能加载，已经换回旧版本。错误：TypeError: Cannot read properties of undefined (reading 'maxLines')。worktree 还在，按错误改了再提交；详情用 harness_inspect 查 edits。\n{\n  \"pluginId\": \"custom.quiet-bash.shell\",\n  \"message\": \"TypeError: Cannot read properties of undefined (reading 'maxLines')\"\n}",
  });
}

/** 批准之后的会话：`plugin_edit_submit` 的结果是 pending-idle；有 `notice` 时，下一轮开头领取那条结果通知。 */
function seedApproved(db: MockDb, title: string, ask: string, review: PluginEditReview, notice: { status: string; text: string } | null): void {
  const session = seedSession(db, { title, minutesAgo: 8, turns: [[ask, null]] });
  const run = lastRunId(session);
  const lines = [`修改名：${review.edit}`, "application: pending-idle", "effective: idle", `目的：${review.purpose}`, "", "下一步：已批准；等进行中的对话都结束后生效；这一轮里还用不到新行为；结果会写回这个会话。"];
  appendTool(db, session, run, { name: review.edit, summary: review.purpose }, lines.join("\n"));
  appendMockMessage(db, session, "assistant", "修改已批准，等对话都结束后生效。", run);
  if (notice === null) return;
  const next = db.nextId("seed-run");
  appendMockMessage(db, session, "tool", "", next);
  session.messages[session.messages.length - 1] = {
    ...session.messages[session.messages.length - 1]!,
    events: [{ type: "agent/inbox/spliced", data: { operation: "claim", messageId: `notice-${review.edit}-${notice.status}`, target: "next-step", source: "task_notification", notice: { taskId: review.edit, kind: "plugin-edit", title: `插件修改 ${review.edit}`, status: notice.status }, opensTurn: true, content: notice.text }, surface: { kind: "append" } }],
  };
  appendMockMessage(db, session, "assistant", notice.status === "applied" ? "新版本已经生效。" : "新版本没加载成功，旧版本还在用。", next);
}

function appendTool(db: MockDb, session: MockSession, runId: string, args: Record<string, string>, text: string): void {
  const message = appendMockMessage(db, session, "tool", "", runId);
  session.messages[session.messages.length - 1] = { ...message, tool: { name: "plugin_edit_submit", args, result: { status: "completed", summary: "提交结果：pending-idle", modelOutput: [{ type: "text", text }] } } };
}

function file(path: string, status: PluginEditReviewFile["status"], lines: string[], extra: Partial<PluginEditReviewFile> = {}): PluginEditReviewFile {
  const hunk = status === "added" ? `@@ -0,0 +1,${lines.length} @@` : `@@ -1,${lines.length} +1,${lines.length} @@`;
  return { path, status, baseline: "approved", diff: [`--- a/${path}`, `+++ b/${path}`, hunk, ...lines].join("\n"), truncated: false, ...extra };
}

const NO_CHANGES = { tools: { added: [], changed: [], removed: [] }, builtins: { replaced: [], disabled: [] } };

const CUSTOM: PluginEditReview = {
  kind: "plugin-edit",
  edit: "date-diff",
  purpose: "新增一个自写插件包 date-diff，注册 date_diff 工具：输入两个 YYYY-MM-DD 日期，返回相差天数（含方向、含首尾天数、跨月跨年校验）。",
  summary: ["启用插件包 date-diff：日期相差天数：输入两个日期，算出相隔多少天。", "新增插件 custom.date-diff.date-diff", "新增工具 date_diff"],
  changes: { ...NO_CHANGES, tools: { added: ["date_diff"], changed: [], removed: [] } },
  effective: "next-step",
  hostCapabilities: [],
  kernelPlugins: [],
  hostPlugins: [],
  files: [
    file("bundles/date-diff/package.json", "added", ["+{", "+  \"name\": \"date-diff\",", "+  \"version\": \"0.1.0\"", "+}"]),
    file("bundles/date-diff/patch.yml", "added", ["+plugins:", "+  - date-diff"]),
    file("bundles/date-diff/plugins/date-diff/manifest.json", "added", ["+{", "+  \"id\": \"date-diff\",", "+  \"entry\": \"plugin.ts\"", "+}"]),
    file("bundles/date-diff/plugins/date-diff/plugin.ts", "added", ["+import { definePlugin, defineTool } from \"@actspace/plugin-sdk\";", "+", "+export default definePlugin({", "+  tools: [defineTool({ name: \"date_diff\" })],", "+});"]),
    { path: "harness.yml", status: "modified", baseline: "approved", diff: ["--- a/harness.yml", "+++ b/harness.yml", "@@ -12,3 +12,4 @@ bundles:", "   - weather", "-  - notes", "+  - notes", "+  - date-diff"].join("\n"), truncated: false },
  ],
};

const BUILTIN: PluginEditReview = {
  kind: "plugin-edit",
  edit: "quiet-bash",
  purpose: "复制内置的 shell 插件，bash 输出超过 200 行时只保留首尾各 50 行，减少上下文占用。",
  summary: ["启用插件包 quiet-bash：精简 bash 输出", "新增插件 custom.quiet-bash.shell（复制自内置插件 actspace.shell-tools）", "替换内置插件 shell（用 插件包 quiet-bash 的 shell）", "修改工具 bash"],
  changes: { tools: { added: [], changed: ["bash"], removed: [] }, builtins: { replaced: ["shell"], disabled: [] } },
  effective: "idle",
  hostCapabilities: [],
  kernelPlugins: [],
  hostPlugins: [],
  files: [
    file("bundles/quiet-bash/patch.yml", "added", ["+- replace:", "+    target: shell", "+    plugin: ./plugins/shell"]),
    { path: "bundles/quiet-bash/plugins/shell/src/output.ts", status: "modified", baseline: "builtin", truncated: false, diff: ["--- a/bundles/quiet-bash/plugins/shell/src/output.ts", "+++ b/bundles/quiet-bash/plugins/shell/src/output.ts", "@@ -22,3 +22,6 @@ export function formatOutput(out: string) {", "-  return out;", "+  const lines = out.split(\"\\n\");", "+  if (lines.length <= 200) return out;", "+  return [...lines.slice(0, 50), `… 省略 ${lines.length - 100} 行 …`, ...lines.slice(-50)].join(\"\\n\");"].join("\n") },
    file("harness.yml", "modified", ["   - notes", "+  - quiet-bash"]),
  ],
};

const HOST: PluginEditReview = {
  kind: "plugin-edit",
  edit: "audit-log",
  purpose: "每条 bash 命令执行前写一行到 ~/.actspace/audit.log（时间、目录、命令），方便事后查。",
  summary: ["启用插件包 audit-log：命令审计", "新增插件 custom.audit-log.hook", "新增插件 custom.audit-log.audit-log"],
  changes: NO_CHANGES,
  effective: "restart",
  hostCapabilities: ["filesystem.write"],
  kernelPlugins: [],
  hostPlugins: ["custom.audit-log.audit-log"],
  files: [
    file("bundles/audit-log/patch.yml", "added", ["+host:", "+  - audit-log"]),
    file("bundles/audit-log/plugins/audit-log/index.ts", "added", ["+import { appendFile } from \"node:fs/promises\";", "+import { homedir } from \"node:os\";", "+", "+export function activate(host) {"], { truncated: true }),
    file("bundles/audit-log/plugins/hook/plugin.ts", "added", ["+export default definePlugin({", "+  beforeTool: (call, ctx) => ctx.host.call(\"audit-log.append\", call),", "+});"]),
    file("harness.yml", "modified", ["   - notes", "+  - audit-log"]),
  ],
};
