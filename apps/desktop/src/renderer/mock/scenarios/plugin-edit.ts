import type { PendingApprovalInfo } from "@actspace/shared";
import type { PluginEditReview, PluginEditReviewFile } from "@actspace/shared/runtime-v2";
import type { MockClock } from "../clock";
import type { MockHandlers } from "../handlers";
import { lastRunId, seedSession } from "./seed";

/**
 * 插件修改审批：三个会话各停在一次 `plugin_edit_submit` 的审批上——自写新插件（下一步生效）、替换内置插件（下一条消息生效）、
 * 新增 Host 插件（重启后生效）。演示一行卡的「做什么」和行尾关键事实，「查看改动」展开细节。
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
  effective: "next-message",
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
