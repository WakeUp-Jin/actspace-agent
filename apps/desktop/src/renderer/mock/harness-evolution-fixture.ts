import type {
  ContextTextWarning,
  EvaluationReplay,
  EvolutionAgentFilter,
  EvolutionApplyResult,
  EvolutionEditDetail,
  EvolutionEditSummary,
  EvolutionHistoryEntry,
  EvolutionOverview,
  HarnessEvolutionSettings,
} from "@actspace/shared";
import type { PluginEditReview, PluginEditReviewContextChange } from "@actspace/shared/runtime-v2";
import { DEFAULT_HARNESS_EVOLUTION_SETTINGS } from "@actspace/shared";
import { createMockEvaluation, type MockEvaluationOptions } from "./harness-evaluation-fixture";

/**
 * 「Harness 自进化」页的示例数据：四条待审核（修改、新写、停用、评估不到）、四种处理中状态、历史和设置。
 * `mockHarnessEvolution()` 返回一份有状态的 `harnessEvolution` 域实现：决定会把修改从待审核里移走并记进历史。
 * 默认 mock 不装它（侧栏入口会多出数字），测试和截图用 `setupBridge({ ...mockHarnessEvolution() })` 或 `createMockBridge({ handlers: { harnessEvolution: … } })`。
 */

const TASKS = ["fix-git", "regex-log", "sqlite-with-gcov", "configure-git-webserver", "nginx-request-logging", "openssl-selfsigned-cert", "password-recovery", "chess-best-move", "polyglot-c-py", "build-linux-kernel-qemu"];
const CURRENT = [2, 1, 0, 2, 2, 2, 0, 1, 0, 2];

function evaluationReport(candidate: readonly number[]) {
  const sum = (values: readonly number[]) => values.reduce((total, value) => total + value, 0);
  const total = TASKS.length * 2;
  return {
    schemaVersion: 1 as const,
    generatedAt: "2026-12-02T03:40:00.000Z",
    datasets: ["terminal-bench-sample@2.0"],
    model: "mock-model",
    place: "local" as const,
    trialsPerTask: 2,
    taskCount: TASKS.length,
    taskWeight: 1 / TASKS.length,
    current: { meanScore: sum(CURRENT) / total, correctTrials: sum(CURRENT), totalTrials: total },
    candidate: { meanScore: sum(candidate) / total, correctTrials: sum(candidate), totalTrials: total },
    delta: (sum(candidate) - sum(CURRENT)) / total,
    tasks: TASKS.map((task, index) => ({ task, trials: 2, current: { meanScore: CURRENT[index]! / 2, correctTrials: CURRENT[index]! }, candidate: { meanScore: candidate[index]! / 2, correctTrials: candidate[index]! } })),
    currentFromBaseline: true,
    resultDir: "/mock/eval",
  };
}

function review(input: Partial<PluginEditReview> & Pick<PluginEditReview, "edit" | "purpose" | "files">): PluginEditReview {
  return { kind: "plugin-edit", summary: [], effective: "next-step", hostCapabilities: [], kernelPlugins: [], hostPlugins: [], ...input };
}

export const MOCK_EVOLUTION_REVIEWS: Record<string, PluginEditReview> = {
  "quiet-bash": review({
    edit: "quiet-bash",
    purpose: "bash 输出太长时，只留开头和结尾",
    reason: "bash 输出占了 34% 的上下文，9 个会话因此被迫压缩。",
    summary: ["替换内置插件 core.shell"],
    effective: "idle",
    evidence: [
      { text: "近 7 天，bash 输出占上下文的 34%，是所有工具里最多的。" },
      { text: "9 个会话因为工具输出太长触发了压缩。" },
      { text: "「修复登录回调」：一次 pnpm test 输出 2,140 行，下一步就压缩了。", sessionId: "mock-session-login" },
    ],
    evaluation: { status: "passed", report: evaluationReport(CURRENT.map((value, index) => (index === 1 || index === 2 ? value + 1 : value))) },
    files: [
      { path: "bundles/quiet-bash/plugins/shell/output.ts", status: "modified", baseline: "builtin", truncated: false, diff: "@@ -22,6 +22,10 @@\n-  return out;\n+  const lines = out.split(\"\\n\");\n+  if (lines.length <= 200) return out;\n+  return [...lines.slice(0, 50), `… 省略 ${lines.length - 100} 行 …`, ...lines.slice(-50)].join(\"\\n\");" },
      { path: "harness.yml", status: "modified", baseline: "approved", truncated: false, diff: "@@ -14,6 +14,7 @@\n   - notes\n+  - quiet-bash" },
    ],
  }),
  "read-path-hint": review({
    edit: "read-path-hint",
    purpose: "读文件找不到路径时，提示相近的文件名",
    reason: "Read 失败的 212 次里，151 次是路径写错。",
    summary: ["新写插件 read-path-hint"],
    evidence: [{ text: "近 7 天 Read 失败 212 次（12%），其中 151 次是路径写错。" }],
    evaluation: { status: "passed", report: evaluationReport(CURRENT) },
    files: [{ path: "bundles/read-path-hint/plugins/path-hint/plugin.ts", status: "added", baseline: "approved", truncated: false, diff: "@@ -0,0 +1,3 @@\n+export default definePlugin({\n+  id: \"path-hint\",\n+});" }],
  }),
  "idle-compact": review({
    edit: "idle-compact",
    purpose: "会话空闲 10 分钟后，提前压缩上下文",
    reason: "压缩平均要 41 秒，63% 发生在你刚发出消息的时候。",
    summary: ["新写 Host 插件 idle-compact"],
    effective: "restart",
    evidence: [{ text: "压缩平均用时 41 秒，其中 63% 发生在用户刚发出消息时。" }],
    evaluation: { status: "unsupported", message: "评估在容器里跑命令行版本，Host 插件的改动跑不到。" },
    files: [{ path: "bundles/idle-compact/host/idle-compact/index.ts", status: "added", baseline: "approved", truncated: false, diff: "@@ -0,0 +1,2 @@\n+const IDLE_MS = 10 * 60 * 1000;\n+export function activate(host) {}" }],
  }),
  "web-search-legacy": review({
    edit: "web-search-legacy",
    purpose: "停用旧的网页搜索插件",
    reason: "30 天里一次也没被调用，新的 web_fetch 已经覆盖它的用法。",
    summary: ["停用插件包 web-search-legacy"],
    evidence: [{ text: "近 30 天，web_search_legacy 工具被调用 0 次。" }],
    evaluation: { status: "not-evaluated", reason: "environment", message: "没有装好 Docker，所以没有评估。" },
    files: [{ path: "harness.yml", status: "modified", baseline: "approved", truncated: false, diff: "@@ -9,7 +9,6 @@\n   - notes\n-  - web-search-legacy" }],
  }),
};

export const MOCK_EVOLUTION_EDITS: readonly EvolutionEditSummary[] = [
  { id: "quiet-bash", title: "bash 输出太长时，只留开头和结尾", reason: "bash 输出占了 34% 的上下文，9 个会话因此被迫压缩。", status: "pending-review" },
  { id: "read-path-hint", title: "读文件找不到路径时，提示相近的文件名", reason: "Read 失败的 212 次里，151 次是路径写错。", status: "pending-review" },
  { id: "idle-compact", title: "会话空闲 10 分钟后，提前压缩上下文", reason: "压缩平均要 41 秒，63% 发生在你刚发出消息的时候。", status: "pending-review" },
  { id: "web-search-legacy", title: "停用旧的网页搜索插件", reason: "30 天里一次也没被调用，新的 web_fetch 已经覆盖它的用法。", status: "pending-review" },
  { id: "todo-check", title: "长任务每 10 步核对一次待办", reason: "超过 30 步的会话里，27% 结束时待办没勾完。", status: "evaluating" },
  { id: "edit-preview", title: "edit 成功后返回改动处前后 3 行", reason: "edit 之后紧跟一次 read 的情况占 41%。", status: "approved", effective: "idle" },
  { id: "grep-limit", title: "grep 默认最多返回 200 条", status: "needs-update", statusNote: "和现在的 Harness 有冲突" },
  { id: "compact-keep-tools", title: "压缩时保留最近 3 次工具调用的原文", status: "failed", statusNote: "加载时出错，旧版本在继续运行。" },
];

export const MOCK_EVOLUTION_HISTORY: readonly EvolutionHistoryEntry[] = [
  { ref: "1111111111111111111111111111111111111111", id: "date-diff", title: "新增工具 date_diff", at: new Date().toISOString(), result: "applied", source: { kind: "user", sessionId: "mock-session-cycle", sessionTitle: "算一下项目周期" } },
  { ref: "2222222222222222222222222222222222222222", id: "read-limit", title: "大文件默认只读前 400 行", at: "2026-11-29T09:00:00.000Z", result: "applied", source: { kind: "harness-engineer" } },
  { ref: "refs/archive/rejected/auto-commit", id: "auto-commit", title: "每轮结束自动提交代码", at: "2026-11-29T08:30:00.000Z", result: "rejected", source: { kind: "harness-engineer", userReason: "不要替我提交代码" } },
  { ref: "refs/archive/abandoned/drop-examples", id: "drop-examples", title: "删掉系统提示词里的工具示例", at: "2026-11-29T03:20:00.000Z", result: "abandoned", source: { kind: "harness-engineer", abandonedReason: "评估里 3 道题变差，改法不对" } },
];

// ── V3 上下文自进化：改动种类、上下文改动、回放、常驻用量和提醒 ──

const READ_DESC_DEFAULT = "读取一个文件的内容。\n路径可以是绝对路径，也可以相对当前工作区。\n返回带行号的文本，最多 2000 行。\n文件太大时会被截断，截断处有提示。\n不能读目录，读目录请用 list。";
const READ_DESC_FINAL = `${READ_DESC_DEFAULT}\n读大文件时先用 offset / limit 分段读，不要一次读整个文件。`;
const IDENTITY_DEFAULT = "你是 ActSpace 的主 Agent，运行在用户的电脑上。\n你可以读写文件、运行命令、浏览网页。\n会话记录会保存在本机，你不需要自己记录它，也不需要告诉用户记录在哪里。\n先理解需求，再动手修改。";
const IDENTITY_FINAL = "你是 ActSpace 的主 Agent，运行在用户的电脑上。\n你可以读写文件、运行命令、浏览网页。\n先理解需求，再动手修改。";
const SKILL_TEXT = "---\nname: review-pr\ndescription: 评审一个 PR：先看改动范围，再逐个文件找问题。\n---\n\n先用 git diff 看改动范围，再逐个文件评审，最后给出结论。";
const COMPACT_DEFAULT = "请把上面的对话压缩成一份摘要，保留目标、已做的决定和还没做完的事。";
const COMPACT_FINAL = `${COMPACT_DEFAULT}\n摘要里写明改过的文件路径。`;

function contextChange(entryId: string, mode: "append" | "replace" | "skill-add", defaultText: string, finalText: string, residentDelta: number): PluginEditReviewContextChange {
  const lines = (text: string) => (text === "" ? [] : text.split("\n"));
  const before = lines(defaultText);
  const after = lines(finalText);
  // 照后端的做法写成整段替换；页面自己按行重算，追加一句话不会显示成整段重写。
  const diff = [`--- a/${entryId}`, `+++ b/${entryId}`, `@@ -${before.length ? 1 : 0},${before.length} +1,${after.length} @@`, ...before.map((line) => `-${line}`), ...after.map((line) => `+${line}`)].join("\n");
  return { entryId, mode, defaultText, finalText, diff, residentDelta };
}

const emptyChanges = { tools: { added: [], changed: [], removed: [] }, builtins: { replaced: [], disabled: [] } };

const REPLAY_RAN: EvaluationReplay = {
  status: "ran",
  sessions: [
    { sessionId: "mock-session-login", title: "修复登录回调", status: "ran", verdict: "improved", reason: "改了以后先分段读了 callback.ts（400 行一段），没有整文件读入，后面没有触发压缩。", model: "claude-sonnet-5-5", workspaceNote: "回放用的是现在的工作区，和当时的不完全一样。", tracePaths: { current: "/mock/harbor/replay/login/current/trajectory.json", candidate: "/mock/harbor/replay/login/candidate/trajectory.json" } },
    { sessionId: "mock-session-cycle", title: "算一下项目周期", status: "ran", verdict: "same", reason: "两边都只读了几十行的小文件，改动没起作用。", model: "claude-sonnet-5-5", modelFallback: true, originalModel: "claude-opus-5-5", tracePaths: { current: "/mock/harbor/replay/cycle/current/trajectory.json", candidate: "/mock/harbor/replay/cycle/candidate/trajectory.json" } },
    { sessionId: "mock-session-sql", title: "排查慢查询", status: "ran", verdict: "improved", reason: "改了以后读 schema.sql 时用了 offset / limit，少读了 1,900 行。", model: "claude-sonnet-5-5", tracePaths: { current: "/mock/harbor/replay/sql/current/trajectory.json", candidate: "/mock/harbor/replay/sql/candidate/trajectory.json" } },
  ],
};

const REPLAY_MIXED: EvaluationReplay = {
  status: "ran",
  sessions: [
    { sessionId: "mock-session-login", title: "修复登录回调", status: "ran", verdict: "worse", reason: "覆盖后模型没有提醒用户会话记录的位置，用户追问了一次。", model: "claude-sonnet-5-5", tracePaths: { current: "/mock/harbor/replay/login/current/trajectory.json", candidate: "/mock/harbor/replay/login/candidate/trajectory.json" } },
    { sessionId: "mock-session-cycle", title: "算一下项目周期", status: "ran", verdict: "same", reason: "两边的回答没有区别。", model: "claude-sonnet-5-5" },
    { sessionId: "mock-session-attach", title: "看一下这份 PDF", status: "skipped", reason: "这个会话带附件，回放不重放附件。" },
  ],
};

const REPLAY_SKIPPED: EvaluationReplay = { status: "skipped", reason: "本机没有 Docker，没法跑回放", sessions: [] };

const V3_REVIEWS: Record<string, PluginEditReview> = {
  "read-hints": review({
    edit: "read-hints",
    purpose: "读大文件时先用 offset / limit 分段读",
    reason: "近 7 天，整文件读取超过 2000 行的有 38 次，其中 21 次随后触发了压缩。",
    summary: ["追加文本 tool/read_file/description"],
    effective: "idle",
    kinds: ["context"],
    evidence: [{ text: "近 7 天，整文件读取超过 2000 行的有 38 次，其中 21 次随后触发了压缩。" }, { text: "「修复登录回调」：一次读入 callback.ts 整个 2,310 行，下一步就压缩了。", sessionId: "mock-session-login" }],
    evaluation: { status: "passed", report: evaluationReport(CURRENT.map((value, index) => (index === 0 || index === 3 ? value + 1 : value))), replay: REPLAY_RAN },
    changes: { ...emptyChanges, context: [contextChange("tool/read_file/description", "append", READ_DESC_DEFAULT, READ_DESC_FINAL, 31)] },
    files: [{ path: "bundles/read-hints/context/tool/read_file/description.md", status: "added", baseline: "approved", truncated: false, diff: "@@ -0,0 +1,4 @@\n+---\n+mode: append\n+---\n+读大文件时先用 offset / limit 分段读，不要一次读整个文件。" }],
  }),
  "slim-identity": review({
    edit: "slim-identity",
    purpose: "精简系统提示里的身份说明",
    reason: "其中关于会话记录的一句，模型从来用不上，每个请求白占 103 字符。",
    summary: ["覆盖文本 system/core/identity"],
    effective: "idle",
    kinds: ["context"],
    evidence: [{ text: "近 30 天，会话记录位置这句话在 1,204 个请求里都没有被引用过。" }],
    evaluation: { status: "not-evaluated", reason: "environment", message: "没有装好 Docker，所以没有评估。", replay: REPLAY_SKIPPED },
    changes: { ...emptyChanges, context: [contextChange("system/core/identity", "replace", IDENTITY_DEFAULT, IDENTITY_FINAL, -41)] },
    files: [{ path: "bundles/slim-identity/context/system/core/identity.md", status: "added", baseline: "approved", truncated: false, diff: "@@ -0,0 +1,5 @@\n+---\n+mode: replace\n+base: 3f9a1c20b7d4\n+---\n+你是 ActSpace 的主 Agent，运行在用户的电脑上。" }],
  }),
  "tune-context": review({
    edit: "tune-context",
    purpose: "补分段读的说明，删掉模型用不上的一句身份提示，并带上评审 Skill",
    reason: "三处都和近 7 天的压缩与浪费有关；评审 Skill 把常用的评审步骤放到按需加载里。",
    summary: ["追加文本 tool/read_file/description", "覆盖文本 system/core/identity", "覆盖文本 message/compaction/prompt", "新增 Skill review-pr"],
    effective: "idle",
    kinds: ["context"],
    evidence: [{ text: "近 7 天，评审类会话里有 6 次重复写了同样的评审步骤。" }],
    evaluation: { status: "passed", report: evaluationReport(CURRENT), replay: REPLAY_MIXED },
    changes: {
      ...emptyChanges,
      context: [
        contextChange("message/compaction/prompt", "replace", COMPACT_DEFAULT, COMPACT_FINAL, 17),
        contextChange("skills/review-pr", "skill-add", "", SKILL_TEXT, 24),
        contextChange("system/core/identity", "replace", IDENTITY_DEFAULT, IDENTITY_FINAL, -41),
        contextChange("tool/read_file/description", "append", READ_DESC_DEFAULT, READ_DESC_FINAL, 31),
      ],
    },
    files: [
      { path: "bundles/tune-context/context/system/core/identity.md", status: "added", baseline: "approved", truncated: false, diff: "@@ -0,0 +1,2 @@\n+---\n+mode: replace" },
      { path: "bundles/tune-context/context/skills/review-pr/SKILL.md", status: "added", baseline: "approved", truncated: false, diff: "@@ -0,0 +1,2 @@\n+---\n+name: review-pr" },
    ],
  }),
  "quiet-bash": { ...MOCK_EVOLUTION_REVIEWS["quiet-bash"]!, kinds: ["tool-plugin"] },
  "date-diff-notes": review({
    edit: "date-diff-notes",
    purpose: "新写 date_diff 工具，并给它补一句使用说明",
    reason: "近 7 天有 14 次在会话里手算日期差，算错了 3 次。",
    summary: ["新写插件 date-diff", "追加文本 tool/date_diff/description"],
    kinds: ["tool-plugin", "context"],
    evidence: [{ text: "近 7 天有 14 次在会话里手算日期差，算错了 3 次。" }],
    evaluation: { status: "passed", report: evaluationReport(CURRENT) },
    changes: { tools: { added: ["date_diff"], changed: [], removed: [] }, builtins: { replaced: [], disabled: [] }, context: [contextChange("tool/date_diff/description", "append", "", "两个日期都写成 YYYY-MM-DD；结果含首尾两天。", 22)] },
    files: [{ path: "bundles/date-diff-notes/plugins/date-diff/plugin.ts", status: "added", baseline: "approved", truncated: false, diff: "@@ -0,0 +1,3 @@\n+export default definePlugin({\n+  id: \"date-diff\",\n+});" }],
  }),
};

// 会长出新 Agent 的那条沿用 date-diff-notes 的审阅内容（只换编号），用来看长标题截断和「批准并起名」。
V3_REVIEWS["date-diff-agent"] = { ...V3_REVIEWS["date-diff-notes"]!, edit: "date-diff-agent" };

const V3_EDITS: readonly EvolutionEditSummary[] = [
  { id: "read-hints", title: "读大文件时先用 offset / limit 分段读", reason: "近 7 天，整文件读取超过 2000 行的有 38 次，其中 21 次随后触发了压缩。", status: "pending-review", kinds: ["context"] },
  { id: "slim-identity", title: "精简系统提示里的身份说明", reason: "其中关于会话记录的一句，模型从来用不上，每个请求白占 103 字符。", status: "pending-review", kinds: ["context"] },
  { id: "tune-context", title: "补分段读的说明，删掉一句身份提示，并带上评审 Skill", reason: "三处都和近 7 天的压缩与浪费有关；评审 Skill 把常用的评审步骤放到按需加载里。", status: "pending-review", kinds: ["context"] },
  { id: "quiet-bash", title: "bash 输出太长时，只留开头和结尾", reason: "bash 输出占了 34% 的上下文，9 个会话因此被迫压缩。", status: "pending-review", kinds: ["tool-plugin"] },
  { id: "date-diff-notes", title: "新写 date_diff 工具，并给它补一句使用说明", reason: "近 7 天有 14 次在会话里手算日期差，算错了 3 次。", status: "pending-review", kinds: ["tool-plugin", "context"] },
  { id: "date-diff-agent", title: "把日期、时区和工作日的计算整理成一个专门处理时间问题的新 Agent，并带上常用的评审步骤和一份使用说明", reason: "近 7 天有 14 次在会话里手算日期差，算错了 3 次。", status: "pending-review", kinds: ["tool-plugin", "context"], createsAgent: true, agentName: "日期助手" },
  { id: "todo-check", title: "长任务每 10 步核对一次待办", reason: "超过 30 步的会话里，27% 结束时待办没勾完。", status: "evaluating", kinds: ["auxiliary-plugin"] },
  { id: "tool-doc-tidy", title: "整理 grep 工具的使用说明，去掉重复的两句", status: "needs-update", statusNote: "和现在的 tool/grep/description 有冲突", kinds: ["context"] },
];

const V3_HISTORY: readonly EvolutionHistoryEntry[] = [
  { ref: "5555555555555555555555555555555555555555", id: "read-limit", title: "大文件默认只读前 400 行", at: "2026-11-29T09:00:00.000Z", result: "applied", source: { kind: "harness-engineer" }, kinds: ["tool-plugin"] },
  { ref: "6666666666666666666666666666666666666666", id: "compaction-note", title: "压缩摘要里写明改过的文件路径", at: "2026-11-29T08:40:00.000Z", result: "applied", source: { kind: "harness-engineer" }, kinds: ["context"] },
  { ref: "refs/archive/rejected/auto-commit", id: "auto-commit", title: "每轮结束自动提交代码", at: "2026-11-29T08:30:00.000Z", result: "rejected", source: { kind: "harness-engineer", userReason: "不要替我提交代码" }, kinds: ["auxiliary-plugin", "context"] },
  { ref: "refs/archive/abandoned/drop-examples", id: "drop-examples", title: "删掉系统提示词里的工具示例", at: "2026-11-29T03:20:00.000Z", result: "abandoned", source: { kind: "harness-engineer", abandonedReason: "评估里 3 道题变差，改法不对" }, kinds: ["context"] },
  { ref: "9999999999999999999999999999999999999999", id: "date-diff", title: "新增工具 date_diff", at: new Date().toISOString(), result: "applied", source: { kind: "user", sessionId: "mock-session-cycle", sessionTitle: "算一下项目周期" }, kinds: ["tool-plugin"] },
];

const warning = (code: ContextTextWarning["code"], entryId: string, message: string, bundle: string): ContextTextWarning => ({ code, entryId, message: `${entryId} ${message}`, bundle });
export const V3_REMINDERS: Record<"none" | "one" | "three", readonly ContextTextWarning[]> = {
  none: [],
  one: [warning("stale-base", "system/core/identity", "的覆盖基于旧版默认文本", "slim-identity")],
  three: [
    warning("stale-base", "system/core/identity", "的覆盖基于旧版默认文本", "slim-identity"),
    warning("user-content-changed", "system/host/user-instructions", "的覆盖已停用：你改过自己的 AGENTS.md", "team-rules"),
    warning("missing-entry", "tool/web_search_legacy/description", "的追加被跳过：这个工具已停用", "search-tips"),
  ],
};

/** 「Harness 自进化」页的 V3 示例：改动种类、上下文改动、回放结果、常驻用量与提醒。`reminders` 是 0 / 1 / 3 条提醒，`resident` 是常驻用量（负数是净减少）。 */
export function mockHarnessEvolutionV3(options: { readonly reminders?: "none" | "one" | "three"; readonly resident?: "normal" | "negative" | "hot"; readonly evaluation?: MockEvaluationOptions } = {}) {
  const used = options.resident === "negative" ? -320 : options.resident === "hot" ? 7480 : 2140;
  return mockHarnessEvolution({
    edits: V3_EDITS,
    reviews: V3_REVIEWS,
    history: V3_HISTORY,
    overview: { resident: { used, limit: 8000 }, contextWarnings: V3_REMINDERS[options.reminders ?? "one"] },
    ...(options.evaluation ? { evaluation: options.evaluation } : {}),
  });
}

export type MockHarnessEvolutionOptions = {
  readonly overview?: Partial<EvolutionOverview>;
  readonly edits?: readonly EvolutionEditSummary[];
  /** 每条修改的审阅内容，默认是上面那四条的；V3 示例用自己的一组。 */
  readonly reviews?: Readonly<Record<string, PluginEditReview>>;
  readonly history?: readonly EvolutionHistoryEntry[];
  /** 评估环境的示例状态（Docker、Harbor、云端是否已连接），见 `harness-evaluation-fixture.ts`。 */
  readonly evaluation?: MockEvaluationOptions;
};

export function mockHarnessEvolution(options: MockHarnessEvolutionOptions = {}) {
  let edits = [...(options.edits ?? MOCK_EVOLUTION_EDITS)];
  let history = [...(options.history ?? MOCK_EVOLUTION_HISTORY)];
  const reviews = options.reviews ?? MOCK_EVOLUTION_REVIEWS;
  let settings: HarnessEvolutionSettings = DEFAULT_HARNESS_EVOLUTION_SETTINGS;
  const evaluation = createMockEvaluation(
    { place: () => settings.evaluation.place, setPlace: (place) => { settings = { ...settings, evaluation: { ...settings.evaluation, place } }; } },
    options.evaluation,
  );
  // 和后端一致：带 `agentId` 只看这个 Agent 的（`main` 是底座，记录上没有 agentId 的也算底座）。
  const mine = <T extends { readonly agentId?: string }>(items: readonly T[], filter: EvolutionAgentFilter): T[] =>
    filter.agentId === undefined ? [...items] : items.filter((item) => (item.agentId ?? "main") === filter.agentId);
  const overview = (filter: EvolutionAgentFilter = {}): EvolutionOverview => ({
    state: "idle",
    lastRunAt: "2026-12-02T03:00:00.000Z",
    nextRunAt: "2026-12-03T03:00:00.000Z",
    pendingReviewCount: mine(edits, filter).filter((edit) => edit.status === "pending-review").length,
    processingCount: mine(edits, filter).filter((edit) => edit.status !== "pending-review").length,
    ...options.overview,
  });
  return {
    "harnessEvolution.overview": async (filter: EvolutionAgentFilter = {}) => overview(filter),
    "harnessEvolution.listEdits": async (filter: EvolutionAgentFilter = {}) => mine(edits, filter),
    "harnessEvolution.getEdit": async (id: string): Promise<EvolutionEditDetail | null> => {
      const edit = edits.find((item) => item.id === id);
      return edit ? { ...edit, review: reviews[id] } : null;
    },
    "harnessEvolution.decide": async ({ id, decision }: { id: string; decision: "approve" | "reject" }): Promise<EvolutionApplyResult> => {
      const edit = edits.find((item) => item.id === id);
      edits = edits.filter((item) => item.id !== id);
      if (edit) history = [{ ref: decision === "approve" ? "e".repeat(40) : `refs/archive/rejected/${id}`, id, title: edit.title, at: new Date().toISOString(), result: decision === "approve" ? "applied" : "rejected", source: { kind: "harness-engineer" } }, ...history];
      return decision === "approve" ? { outcome: "approved", effective: reviews[id]?.effective ?? "next-step", applied: (reviews[id]?.effective ?? "next-step") === "next-step" } : { outcome: "rejected" };
    },
    "harnessEvolution.retry": async (id: string): Promise<EvolutionApplyResult> => {
      edits = edits.filter((item) => item.id !== id);
      return { outcome: "approved", effective: "next-step", applied: true };
    },
    "harnessEvolution.history": async (filter: EvolutionAgentFilter = {}) => mine(history, filter),
    "harnessEvolution.runNow": async () => ({ started: true as const, runId: "mock-run" }),
    "harnessEvolution.stop": async () => undefined,
    "harnessEvolution.lastRunSession": async () => ({ sessionId: "mock-run-session", running: false }),
    "harnessEvolution.getSettings": async () => settings,
    "harnessEvolution.setSettings": async (patch: { schedule?: Partial<HarnessEvolutionSettings["schedule"]>; evaluation?: Partial<HarnessEvolutionSettings["evaluation"]> }) => {
      settings = { ...settings, schedule: { ...settings.schedule, ...patch.schedule }, evaluation: { ...settings.evaluation, ...patch.evaluation } };
      return settings;
    },
    ...evaluation,
  };
}
