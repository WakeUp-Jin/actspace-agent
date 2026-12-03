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
    { title: "给 read_file 补一句说明", ask: "read_file 的说明里加一句：读大文件先用 offset / limit 分段读。", review: CONTEXT_ONE },
    { title: "整理几处提示并带评审 Skill", ask: "补分段读的说明，删掉模型用不上的一句身份提示，再带一个评审 Skill。", review: CONTEXT_MULTI },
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

const READ_DESC_DEFAULT = "读取一个文件的内容。\n路径可以是绝对路径，也可以相对当前工作区。\n返回带行号的文本，最多 2000 行。";
const IDENTITY_DEFAULT = "你是 ActSpace 的主 Agent，运行在用户的电脑上。\n你可以读写文件、运行命令、浏览网页。\n会话记录会保存在本机，你不需要自己记录它。\n先理解需求，再动手修改。";

/** 上下文文件改动的一个条目：`diff` 照后端的做法写成整段替换，页面会自己按行重算。 */
function contextChange(entryId: string, mode: "append" | "replace" | "skill-add", defaultText: string, finalText: string, residentDelta: number) {
  const lines = (text: string) => (text === "" ? [] : text.split("\n"));
  const before = lines(defaultText);
  const after = lines(finalText);
  const diff = [`--- a/${entryId}`, `+++ b/${entryId}`, `@@ -${before.length ? 1 : 0},${before.length} +1,${after.length} @@`, ...before.map((line) => `-${line}`), ...after.map((line) => `+${line}`)].join("\n");
  return { entryId, mode, defaultText, finalText, diff, residentDelta };
}

const READ_DESC_FINAL = `${READ_DESC_DEFAULT}\n读大文件时先用 offset / limit 分段读，不要一次读整个文件。`;
const IDENTITY_FINAL = "你是 ActSpace 的主 Agent，运行在用户的电脑上。\n你可以读写文件、运行命令、浏览网页。\n先理解需求，再动手修改。";
const SKILL_TEXT = "---\nname: review-pr\ndescription: 评审一个 PR：先看改动范围，再逐个文件找问题。\n---\n\n先用 git diff 看改动范围，再逐个文件评审。";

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

const CONTEXT_ONE: PluginEditReview = {
  kind: "plugin-edit",
  edit: "read-hints",
  purpose: "给 read_file 的说明补一句：读大文件先用 offset / limit 分段读。",
  summary: ["启用插件包 read-hints：读文件提示", "追加文本 tool/read_file/description"],
  changes: { ...NO_CHANGES, context: [contextChange("tool/read_file/description", "append", READ_DESC_DEFAULT, READ_DESC_FINAL, 31)] },
  effective: "idle",
  hostCapabilities: [],
  kernelPlugins: [],
  hostPlugins: [],
  files: [
    file("bundles/read-hints/context/tool/read_file/description.md", "added", ["+---", "+mode: append", "+---", "+读大文件时先用 offset / limit 分段读，不要一次读整个文件。"]),
    file("harness.yml", "modified", ["   - notes", "+  - read-hints"]),
  ],
};

const CONTEXT_MULTI: PluginEditReview = {
  kind: "plugin-edit",
  edit: "tune-context",
  purpose: "补分段读的说明，删掉模型用不上的一句身份提示，并带上评审 Skill。",
  summary: ["启用插件包 tune-context：整理提示", "追加文本 tool/read_file/description", "覆盖文本 system/core/identity", "新增 Skill review-pr"],
  changes: {
    ...NO_CHANGES,
    context: [
      contextChange("skills/review-pr", "skill-add", "", SKILL_TEXT, 24),
      contextChange("system/core/identity", "replace", IDENTITY_DEFAULT, IDENTITY_FINAL, -41),
      contextChange("tool/read_file/description", "append", READ_DESC_DEFAULT, READ_DESC_FINAL, 31),
    ],
  },
  effective: "idle",
  hostCapabilities: [],
  kernelPlugins: [],
  hostPlugins: [],
  files: [
    file("bundles/tune-context/context/system/core/identity.md", "added", ["+---", "+mode: replace", "+base: 3f9a1c20b7d4", "+---", "+你是 ActSpace 的主 Agent，运行在用户的电脑上。"]),
    file("bundles/tune-context/context/tool/read_file/description.md", "added", ["+---", "+mode: append", "+---", "+读大文件时先用 offset / limit 分段读，不要一次读整个文件。"]),
    file("bundles/tune-context/context/skills/review-pr/SKILL.md", "added", ["+---", "+name: review-pr", "+---"]),
    file("harness.yml", "modified", ["   - notes", "+  - tune-context"]),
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
