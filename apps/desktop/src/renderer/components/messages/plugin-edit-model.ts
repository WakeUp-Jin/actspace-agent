/** 插件修改审批卡和审批结束后那一行的纯函数。 */
import type { MessageBlock } from "@actspace/shared";
import type { PluginEditReview, PluginEditReviewFile } from "@actspace/shared/runtime-v2";
import { TIMING_TEXT } from "../extensions/plugin-bundles-model";
import { contextHeadline } from "../context-changes/context-change-model";
import { parseUnifiedDiff } from "../turn-tail/turn-tail-data";

/** 固定的提示：这些代码没有隔离，只在这次修改带了插件代码时显示（见 `hasPluginCode`）。 */
export const PLUGIN_EDIT_FIXED_WARNING = "这些代码会在应用进程里运行，没有隔离。";

/**
 * 这次修改有没有插件代码：根或 `agents/<id>/` 下的 `harness.yml`、Agent 自己的 `context/**`、包里的上下文文件（`bundles/<包>/context/**`）和包的描述文件
 * （`package.json`、`patch.yml`）都不算，其余的文件才会在应用进程里运行。纯文本包因此没有「没有隔离」那一行。
 */
export function hasPluginCode(files: readonly Pick<PluginEditReviewFile, "path">[]): boolean {
  return files.some(({ path }) => !/^(?:harness\.yml$|agents\/[^/]+\/(?:harness\.yml$|context\/))/.test(path) && !/^bundles\/[^/]+\/(?:context\/|package\.json$|patch\.yml$)/.test(path));
}

export const FILE_STATUS_TEXT: Record<PluginEditReviewFile["status"], string> = { added: "新增", modified: "修改", deleted: "删除" };

export function countDiff(diff: string): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  // review.ts normalizes Git output to file headers + hunks. Only hunk data
  // contributes; a data line can itself start with --- or +++.
  for (const hunk of parseUnifiedDiff(diff)) for (const line of hunk.lines) {
    if (line.startsWith("+")) added++;
    else if (line.startsWith("-")) removed++;
  }
  return { added, removed };
}

export function totalDiff(files: readonly PluginEditReviewFile[]): { added: number; removed: number } {
  return files.reduce((total, file) => {
    const count = countDiff(file.diff);
    return { added: total.added + count.added, removed: total.removed + count.removed };
  }, { added: 0, removed: 0 });
}

export function timingText(effective: PluginEditReview["effective"]): string {
  return TIMING_TEXT[effective];
}

/**
 * 一行卡里的「做什么」：先看结构化的工具变化，没有就取摘要第一行冒号前的部分（旧数据没有 `changes`）。
 * 规则见 front-中间消息区规范「插件修改审批卡」。
 */
export function headlineText(review: Pick<PluginEditReview, "summary" | "changes">): string {
  const tools = review.changes?.tools;
  const parts = tools ? [
    tools.added.length > 0 ? `新增工具 ${tools.added.join("、")}` : "",
    tools.changed.length > 0 ? `修改工具 ${tools.changed.join("、")}` : "",
    tools.removed.length > 0 ? `去掉工具 ${tools.removed.join("、")}` : "",
  ].filter(Boolean) : [];
  // 上下文改动：只有一个文本条目时写 id，多个写「等 N 个」；窄窗时这一段和其他「做什么」一起先被截断。
  const context = review.changes?.context ?? [];
  if (context.length > 0) parts.push(contextHeadline(context));
  if (parts.length > 0) return parts.join("，");
  const first = review.summary[0]?.split("：")[0]?.trim();
  return first || "插件修改";
}

/** 名单只有一个时写名字，多个时写数量。 */
function nameOrCount(names: readonly string[], one: string, many: (count: number) => string): string {
  return names.length === 1 ? `${one} ${names[0]}` : many(names.length);
}

/**
 * 一行卡行尾的关键事实（warning 色），没有时返回 null。按 Host 插件 → Host 能力 → 内核插件 → 替换内置 → 停用内置
 * 取第一个命中的，后面接生效时机（下一步生效不接）；都没命中时只在不是下一步生效时写生效时机。
 */
export function keyFactText(review: Pick<PluginEditReview, "effective" | "hostPlugins" | "hostCapabilities" | "kernelPlugins" | "changes">): string | null {
  const builtins = review.changes?.builtins;
  const fact = review.hostPlugins.length > 0 ? nameOrCount(review.hostPlugins, "Host 插件", (count) => `Host 插件 ${count} 个`)
    : review.hostCapabilities.length > 0 ? nameOrCount(review.hostCapabilities, "要用 Host 能力", (count) => `要用 Host 能力 ${count} 项`)
      : review.kernelPlugins.length > 0 ? nameOrCount(review.kernelPlugins, "改内核插件", (count) => `改内核插件 ${count} 个`)
        : builtins && builtins.replaced.length > 0 ? nameOrCount(builtins.replaced, "替换内置", (count) => `替换内置插件 ${count} 个`)
          : builtins && builtins.disabled.length > 0 ? nameOrCount(builtins.disabled, "停用内置", (count) => `停用内置插件 ${count} 个`)
            : null;
  const timing = review.effective === "next-step" ? null : timingText(review.effective);
  if (fact === null) return timing;
  return timing ? `${fact} · ${timing}` : fact;
}

/** `bundles/` 下的文件都属于同一个插件包时返回 `bundles/<包>/`，文件行去掉这个前缀；否则 null。顶层文件（harness.yml）不影响。 */
export function sharedBundlePrefix(files: readonly Pick<PluginEditReviewFile, "path">[]): string | null {
  const bundles = new Set(files.map((file) => /^bundles\/[^/]+\//.exec(file.path)?.[0]).filter((prefix): prefix is string => prefix !== undefined));
  return bundles.size === 1 ? [...bundles][0]! : null;
}

export function baselineText(file: PluginEditReviewFile): string {
  return file.baseline === "builtin" ? "基准：复制来源的内置插件，只显示 Agent 改动的地方" : "基准：已批准的提交";
}

// ── 审批结束后的一行：内容来自 plugin_edit_submit 的工具结果文本（`修改名：…`、`application: …`、`effective: …`、`目的：…`）──

const RESULT_TITLE_PREFIX = "提交结果：";
const PLUGIN_EDIT_SUBMIT_TOOL = "plugin_edit_submit";

export type PluginEditResult = {
  application: string;
  effective?: PluginEditReview["effective"];
  /** 结果文本里「目的：」那一行，用作这一行的说明。 */
  purpose?: string;
  /** 修改名，对应收件箱里结果通知的 taskId；老会话的结果文本里没有。 */
  edit?: string;
  /** 失败时结果文本里「失败 N 条：」起的错误详情。 */
  failureText?: string;
};

/** 旧会话记录里的 `next-message` 就是现在的 `idle`。 */
function normalizeTiming(value: string | undefined): PluginEditReview["effective"] | undefined {
  if (value === "next-message") return "idle";
  return value === "next-step" || value === "idle" || value === "restart" ? value : undefined;
}

/**
 * 工具结果块是不是一次 plugin_edit_submit 的结果；不是返回 null。
 * 真实会话里这个块是通用工具块：标题是工具名 `plugin_edit_submit`（不带 toolName 字段），`提交结果：…` 在内容第一行；
 * 流式时带 toolName。三种来源任选其一即可，application 取标题、内容第一行或 `application:` 行。
 */
export function parsePluginEditResult(block: { title: string; content: string; toolName?: string }): PluginEditResult | null {
  const fromTitle = block.title.startsWith(RESULT_TITLE_PREFIX) ? block.title.slice(RESULT_TITLE_PREFIX.length).trim() : null;
  const fromContent = /^application:\s*(\S+)/m.exec(block.content)?.[1] ?? null;
  const fromFirstLine = block.content.startsWith(RESULT_TITLE_PREFIX) ? /^提交结果：\s*(\S+)/.exec(block.content)?.[1] ?? null : null;
  const isSubmit = block.toolName === PLUGIN_EDIT_SUBMIT_TOOL || block.title === PLUGIN_EDIT_SUBMIT_TOOL;
  const application = fromTitle ?? fromFirstLine ?? (isSubmit ? fromContent : null);
  if (!application) return null;
  const effective = normalizeTiming(/^effective:\s*(\S+)\s*$/m.exec(block.content)?.[1]);
  const purpose = /^目的：(.+)$/m.exec(block.content)?.[1]?.trim();
  const edit = /^修改名：(.+)$/m.exec(block.content)?.[1]?.trim();
  const failureStart = block.content.search(/^失败 \d+ 条：/m);
  const failureText = failureStart < 0 ? undefined : block.content.slice(failureStart).trim();
  return { application, ...(effective ? { effective } : {}), ...(purpose ? { purpose } : {}), ...(edit ? { edit } : {}), ...(failureText ? { failureText } : {}) };
}

/** 插件修改的结果通知（收件箱里 `kind: "plugin-edit"` 的那条）：`status` 取 `applied | apply-failed | restart-failed | merge-failed`，`content` 是带错误的原文。 */
export type PluginEditOutcome = { status: string; content: string };

type NoticeBlock = Extract<MessageBlock, { kind: "background_notice" }>;

/** 结果通知的显示：已生效，或未生效的原因。老会话里没有 `apply-failed`，只有 `restart-failed`、`merge-failed`。 */
export function outcomeReason(status: string): string | null {
  if (status === "applied") return null;
  return status === "merge-failed" ? "合并失败" : "加载失败";
}

/** 分隔行上的一句话：「插件修改 修改名 已生效」或「… 未生效 · 加载失败」。 */
export function pluginEditNoticeLabel(notice: Pick<NoticeBlock, "title" | "status">): string {
  const reason = outcomeReason(notice.status);
  return reason ? `${notice.title} 未生效 · ${reason}` : `${notice.title} 已生效`;
}

/**
 * 把收件箱里的结果通知对到会话里还在等的那几张卡（结果是 pending-idle 或 restart-required 的 plugin_edit_submit）。
 * 通知的 taskId 是修改名；同名修改提交过几次时，对到它之前最近的一张还没有结果的卡。返回 卡片块 id → 结果。
 */
export function pluginEditOutcomes(messages: readonly MessageBlock[]): ReadonlyMap<string, PluginEditOutcome> {
  const waiting = new Map<string, string[]>();
  const outcomes = new Map<string, PluginEditOutcome>();
  for (const message of messages) {
    if (message.kind === "tool" && !message.isError) {
      const result = parsePluginEditResult(message);
      if ((result?.application === "pending-idle" || result?.application === "restart-required") && result.edit) {
        waiting.set(result.edit, [...(waiting.get(result.edit) ?? []), message.id]);
      }
    } else if (message.kind === "background_notice" && message.taskKind === "plugin-edit") {
      const cards = waiting.get(message.taskId);
      const card = cards?.pop();
      if (card !== undefined) outcomes.set(card, { status: message.status, content: message.content });
    }
  }
  return outcomes;
}

export type PluginEditResultView = {
  verb: string;
  result: string;
  tone: "ok" | "wait" | "denied" | "failed";
  /** 行尾的一段：生效时机，或未生效的原因；被拒绝的没有。 */
  timing?: string;
  /** 行尾那段的颜色；不写时，等重启的是 wait，其余是 ok。 */
  timingTone?: "ok" | "wait" | "failed";
  /** 还在等（重启或空闲），带「立即重启」。 */
  restart: boolean;
  /** 未生效时可以展开的错误原文。 */
  detail?: string;
};

function failedView(reason: string | null, detail: string | undefined): PluginEditResultView {
  return { verb: "修改插件", result: "未生效", tone: "failed", ...(reason ? { timing: reason, timingTone: "failed" as const } : {}), restart: false, ...(detail ? { detail } : {}) };
}

export function describeResult(result: PluginEditResult, outcome?: PluginEditOutcome): PluginEditResultView {
  if (outcome && (result.application === "pending-idle" || result.application === "restart-required")) {
    const reason = outcomeReason(outcome.status);
    return reason ? failedView(reason, outcome.content.trim() || undefined) : { verb: "修改插件", result: "已生效", tone: "ok", restart: false };
  }
  switch (result.application) {
    // 空闲时提交的当场换好了，没有「什么时候生效」可说。
    case "applied": return { verb: "修改插件", result: "已生效", tone: "ok", ...(result.effective === "idle" ? {} : { timing: TIMING_TEXT[result.effective ?? "next-step"] }), restart: false };
    case "pending-idle": return { verb: "修改插件", result: "已批准", tone: "ok", timing: TIMING_TEXT.idle, timingTone: "wait", restart: true };
    case "restart-required": return { verb: "修改插件", result: "等待重启", tone: "wait", timing: TIMING_TEXT.restart, timingTone: "wait", restart: true };
    case "rejected": return { verb: "拒绝修改插件", result: "已拒绝", tone: "denied", restart: false };
    case "load-failed": return failedView("加载失败", result.failureText);
    default: return failedView(null, undefined);
  }
}
