/** 插件修改审批卡和审批结束后那一行的纯函数。 */
import type { PluginEditReview, PluginEditReviewFile } from "@actspace/shared/runtime-v2";
import { TIMING_TEXT } from "../extensions/plugin-bundles-model";

/** 固定的提示：这些代码没有隔离，审批卡上始终显示，不随内容变化。 */
export const PLUGIN_EDIT_FIXED_WARNING = "这些代码会在应用进程里运行，没有隔离。";

export const FILE_STATUS_TEXT: Record<PluginEditReviewFile["status"], string> = { added: "新增", modified: "修改", deleted: "删除" };

export function countDiff(diff: string): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  for (const line of diff.split("\n")) {
    if (line.startsWith("+") && !line.startsWith("+++")) added++;
    else if (line.startsWith("-") && !line.startsWith("---")) removed++;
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

// ── 审批结束后的一行：内容来自 plugin_edit_submit 的工具结果文本（`application: …`、`effective: …`、`目的：…`）──

const RESULT_TITLE_PREFIX = "提交结果：";
const PLUGIN_EDIT_SUBMIT_TOOL = "plugin_edit_submit";

export type PluginEditResult = {
  application: string;
  effective?: PluginEditReview["effective"];
  /** 结果文本里「目的：」那一行，用作这一行的说明。 */
  purpose?: string;
};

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
  const effective = /^effective:\s*(next-step|next-message|restart)\s*$/m.exec(block.content)?.[1] as PluginEditResult["effective"] | undefined;
  const purpose = /^目的：(.+)$/m.exec(block.content)?.[1]?.trim();
  return { application, ...(effective ? { effective } : {}), ...(purpose ? { purpose } : {}) };
}

export type PluginEditResultView = {
  verb: string;
  result: string;
  tone: "ok" | "wait" | "denied" | "failed";
  /** 生效时机；被拒绝和没生效的没有。 */
  timing?: string;
  restart: boolean;
};

export function describeResult(result: PluginEditResult): PluginEditResultView {
  switch (result.application) {
    case "applied": return { verb: "修改插件", result: "已生效", tone: "ok", timing: TIMING_TEXT[result.effective ?? "next-step"], restart: false };
    case "restart-required": return { verb: "修改插件", result: "等待重启", tone: "wait", timing: TIMING_TEXT.restart, restart: true };
    case "rejected": return { verb: "拒绝修改插件", result: "已拒绝", tone: "denied", restart: false };
    default: return { verb: "修改插件", result: "未生效", tone: "failed", restart: false };
  }
}
