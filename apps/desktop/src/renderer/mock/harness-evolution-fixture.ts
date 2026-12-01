import type {
  EvaluationEnvironment,
  EvolutionApplyResult,
  EvolutionEditDetail,
  EvolutionEditSummary,
  EvolutionHistoryEntry,
  EvolutionOverview,
  HarnessEvolutionSettings,
} from "@actspace/shared";
import type { PluginEditReview } from "@actspace/shared/runtime-v2";
import { DEFAULT_HARNESS_EVOLUTION_SETTINGS } from "@actspace/shared";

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

const REVIEWS: Record<string, PluginEditReview> = {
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

const INITIAL_EDITS: readonly EvolutionEditSummary[] = [
  { id: "quiet-bash", title: "bash 输出太长时，只留开头和结尾", reason: "bash 输出占了 34% 的上下文，9 个会话因此被迫压缩。", status: "pending-review" },
  { id: "read-path-hint", title: "读文件找不到路径时，提示相近的文件名", reason: "Read 失败的 212 次里，151 次是路径写错。", status: "pending-review" },
  { id: "idle-compact", title: "会话空闲 10 分钟后，提前压缩上下文", reason: "压缩平均要 41 秒，63% 发生在你刚发出消息的时候。", status: "pending-review" },
  { id: "web-search-legacy", title: "停用旧的网页搜索插件", reason: "30 天里一次也没被调用，新的 web_fetch 已经覆盖它的用法。", status: "pending-review" },
  { id: "todo-check", title: "长任务每 10 步核对一次待办", reason: "超过 30 步的会话里，27% 结束时待办没勾完。", status: "evaluating" },
  { id: "edit-preview", title: "edit 成功后返回改动处前后 3 行", reason: "edit 之后紧跟一次 read 的情况占 41%。", status: "approved", effective: "idle" },
  { id: "grep-limit", title: "grep 默认最多返回 200 条", status: "expired", statusNote: "和现在的 Harness 有冲突" },
  { id: "compact-keep-tools", title: "压缩时保留最近 3 次工具调用的原文", status: "failed", statusNote: "加载时出错，旧版本在继续运行。" },
];

const INITIAL_HISTORY: readonly EvolutionHistoryEntry[] = [
  { id: "date-diff", title: "新增工具 date_diff", at: "2026-12-02T01:10:00.000Z", result: "applied", source: { kind: "user", sessionId: "mock-session-cycle", sessionTitle: "算一下项目周期" } },
  { id: "read-limit", title: "大文件默认只读前 400 行", at: "2026-11-29T09:00:00.000Z", result: "applied", source: { kind: "harness-engineer" } },
  { id: "auto-commit", title: "每轮结束自动提交代码", at: "2026-11-29T08:30:00.000Z", result: "rejected", source: { kind: "harness-engineer", userReason: "不要替我提交代码" } },
  { id: "drop-examples", title: "删掉系统提示词里的工具示例", at: "2026-11-29T03:20:00.000Z", result: "abandoned", source: { kind: "harness-engineer", abandonedBecause: "evaluation-worse" } },
];

/** 评估环境跟着评估位置走：本机查 Docker，云端查 Daytona API key。 */
function environmentFor(place: "local" | "cloud"): EvaluationEnvironment {
  const cloud = place === "cloud";
  return {
    available: !cloud,
    checks: [
      { id: "docker", ok: true, required: !cloud, detail: "27.3.1" },
      { id: "python", ok: true, required: true, detail: "3.12.4" },
      { id: "harbor", ok: true, required: true, detail: "0.1.40" },
      { id: "daytona-api-key", ok: false, required: cloud, detail: cloud ? "没有设置 DAYTONA_API_KEY" : "只有云端评估需要" },
    ],
  };
}

export type MockHarnessEvolutionOptions = {
  readonly overview?: Partial<EvolutionOverview>;
  readonly edits?: readonly EvolutionEditSummary[];
};

export function mockHarnessEvolution(options: MockHarnessEvolutionOptions = {}) {
  let edits = [...(options.edits ?? INITIAL_EDITS)];
  let history = [...INITIAL_HISTORY];
  let settings: HarnessEvolutionSettings = DEFAULT_HARNESS_EVOLUTION_SETTINGS;
  const overview = (): EvolutionOverview => ({
    state: "idle",
    lastRunAt: "2026-12-02T03:00:00.000Z",
    nextRunAt: "2026-12-03T03:00:00.000Z",
    pendingReviewCount: edits.filter((edit) => edit.status === "pending-review").length,
    processingCount: edits.filter((edit) => edit.status !== "pending-review").length,
    ...options.overview,
  });
  return {
    "harnessEvolution.overview": async () => overview(),
    "harnessEvolution.listEdits": async () => edits,
    "harnessEvolution.getEdit": async (id: string): Promise<EvolutionEditDetail | null> => {
      const edit = edits.find((item) => item.id === id);
      return edit ? { ...edit, review: REVIEWS[id] } : null;
    },
    "harnessEvolution.decide": async ({ id, decision }: { id: string; decision: "approve" | "reject" }): Promise<EvolutionApplyResult> => {
      const edit = edits.find((item) => item.id === id);
      edits = edits.filter((item) => item.id !== id);
      if (edit) history = [{ id, title: edit.title, at: new Date().toISOString(), result: decision === "approve" ? "applied" : "rejected", source: { kind: "harness-engineer" } }, ...history];
      return decision === "approve" ? { outcome: "approved", effective: REVIEWS[id]?.effective ?? "next-step", applied: (REVIEWS[id]?.effective ?? "next-step") === "next-step" } : { outcome: "rejected" };
    },
    "harnessEvolution.retry": async (id: string): Promise<EvolutionApplyResult> => {
      edits = edits.filter((item) => item.id !== id);
      return { outcome: "approved", effective: "next-step", applied: true };
    },
    "harnessEvolution.abandon": async (id: string) => { edits = edits.filter((item) => item.id !== id); },
    "harnessEvolution.history": async () => history,
    "harnessEvolution.runNow": async () => ({ started: true as const, runId: "mock-run" }),
    "harnessEvolution.stop": async () => undefined,
    "harnessEvolution.lastRunSession": async () => ({ sessionId: "mock-run-session", running: false }),
    "harnessEvolution.getSettings": async () => settings,
    "harnessEvolution.setSettings": async (patch: { schedule?: Partial<HarnessEvolutionSettings["schedule"]>; evaluation?: Partial<HarnessEvolutionSettings["evaluation"]> }) => {
      settings = { ...settings, schedule: { ...settings.schedule, ...patch.schedule }, evaluation: { ...settings.evaluation, ...patch.evaluation } };
      return settings;
    },
    "harnessEvolution.checkEnvironment": async () => environmentFor(settings.evaluation.place),
  };
}
