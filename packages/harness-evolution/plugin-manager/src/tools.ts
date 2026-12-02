import type { DiscardResult, EditFailure, StartEditResult, SubmitResult } from "@actspace/harness-repo";
import { PLUGIN_EDIT_REVIEW_LIMITS, type PluginEditEvidence } from "@actspace/shared/runtime-v2";
import type { InspectInput, InspectQuery, InspectResult } from "./inspect-types.js";

/** `plugin_edit_start` input as the tool receives it; the Host adds the calling Session. */
export type PluginEditStartInput = { name: string; purpose: string; copy?: string[]; bundle?: string; revert?: string };
/** `reason` and `evidence` are for a passive edit (a Harness engineer's run); the Host requires them there and ignores them for an active edit. */
export type PluginEditSubmitInput = { name: string; summary: string; reason?: string; evidence?: PluginEditEvidence[] };
export type PluginEditDiscardInput = { name: string; reason: string };

/** A tool argument the Host refuses before doing anything. Recognised by `name`. */
export class ToolInputError extends Error {
  override readonly name = "ToolInputError" as const;
}

export const PLUGIN_EDIT_TOOL_NAMES = ["harness_inspect", "plugin_edit_start", "plugin_edit_submit", "plugin_edit_discard"] as const;
export type PluginEditToolName = (typeof PLUGIN_EDIT_TOOL_NAMES)[number];

const NAME = { type: "string", pattern: "^[a-z0-9][a-z0-9-]{0,39}$", description: "修改名：小写字母、数字、连字符，最长 40 个字符。" } as const;
const QUERIES: readonly InspectQuery[] = ["entries", "plugins", "runtime", "edits", "history"];

/** Definitions of the four tools (design V1-04 §1–5): description and input schema. */
export const PLUGIN_EDIT_TOOLS: Record<PluginEditToolName, { description: string; inputSchema: Record<string, unknown> }> = {
  harness_inspect: {
    description: "查询 Harness 现在运行成什么样。只读。不带参数返回概览；query: plugins 返回插件树（profile → 插件包 → 插件，带状态、依赖、生效时机），再带 plugin 返回某个插件的配置、清单和源码位置；runtime 返回路径、已批准的提交和这次启动的情况；entries 返回运行中的完整条目表；edits 返回进行中的修改和 harnessUsers（正在使用 Harness 的数量）；history 返回最近的提交和放弃的修改。改插件之前先读 actspace-docs skill。",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", enum: [...QUERIES], description: "查询项。不填返回概览。" },
        plugin: { type: "string", description: "插件 id（内置插件的条目 id，或者 插件包/插件文件夹）。只和 query: plugins 一起用。" },
      },
      additionalProperties: false,
    },
  },
  plugin_edit_start: {
    description: "开始一次插件修改：Host 从 main 开一个 worktree，返回它的路径。之后在这个目录里写文件，再用 plugin_edit_submit 提交。只在用户要求新增、修改或删除插件时使用。同名的修改已经存在时返回它的现状。",
    inputSchema: {
      type: "object",
      properties: {
        name: NAME,
        purpose: { type: "string", minLength: 1, description: "这次修改要解决什么。显示在审批卡上，也写进提交信息。" },
        copy: { type: "array", items: { type: "string", minLength: 1 }, description: "要复制出来改的内置插件 id，可以多个。" },
        bundle: { type: "string", minLength: 1, description: "复制到哪个插件包，默认用修改名。" },
        revert: { type: "string", minLength: 1, description: "要回滚的提交 id。" },
      },
      required: ["name", "purpose"],
      additionalProperties: false,
    },
  },
  plugin_edit_submit: {
    description: "提交一次插件修改：Host 检查、请用户审批一次、构建、加载并合并。结果的 application 字段说明发生了什么，nextStep 说明下一步做什么。Harness 工程师（被动修改）提交时必须写 reason 和 evidence：Host 检查、构建后先评估，application 是 evaluating 就表示已经交给后台评估，结果和审批都不在这一轮里等；评估变差的报告会送回这个会话。",
    inputSchema: {
      type: "object",
      properties: {
        name: NAME,
        summary: { type: "string", minLength: 1, description: "一句话说明改了什么，写进提交信息。" },
        reason: { type: "string", minLength: 1, maxLength: PLUGIN_EDIT_REVIEW_LIMITS.reasonChars, description: "被动修改必填：一句话说明为什么要改这里，显示在待审核列表的标题下面。" },
        evidence: {
          type: "array", maxItems: PLUGIN_EDIT_REVIEW_LIMITS.evidenceItems,
          items: {
            type: "object",
            properties: {
              text: { type: "string", minLength: 1, maxLength: PLUGIN_EDIT_REVIEW_LIMITS.evidenceChars, description: "一条依据，一句话。" },
              sessionId: { type: "string", minLength: 1, description: "依据出自哪个会话；用户点这条依据能打开那个会话。" },
            },
            required: ["text"], additionalProperties: false,
          },
          description: "被动修改必填：这次修改的依据，至少一条。",
        },
      },
      required: ["name", "summary"],
      additionalProperties: false,
    },
  },
  plugin_edit_discard: {
    description: "放弃一次插件修改：Host 把 worktree 的内容存成归档引用，然后删除 worktree 和分支。",
    inputSchema: {
      type: "object",
      properties: { name: NAME, reason: { type: "string", minLength: 1, description: "放弃的原因。" } },
      required: ["name", "reason"],
      additionalProperties: false,
    },
  },
};

type Args = Readonly<Record<string, unknown>>;

export function parseInspectInput(args: Args): InspectInput {
  const query = optionalString(args, "query");
  const plugin = optionalString(args, "plugin");
  if (query !== undefined && !QUERIES.includes(query as InspectQuery)) throw new ToolInputError(`query 只能是 ${QUERIES.join("、")}，或者不填。`);
  if (plugin !== undefined && query !== "plugins") throw new ToolInputError("plugin 只能和 query: \"plugins\" 一起用。");
  return { ...(query !== undefined ? { query: query as InspectQuery } : {}), ...(plugin !== undefined ? { plugin } : {}) };
}

export function parseStartInput(args: Args): PluginEditStartInput {
  const copy = args.copy;
  if (copy !== undefined && (!Array.isArray(copy) || copy.some((item) => typeof item !== "string" || item.trim() === ""))) throw new ToolInputError("copy 要写内置插件 id 的列表，例如 [\"filesystem-read\"]。");
  const bundle = optionalString(args, "bundle");
  const revert = optionalString(args, "revert");
  return {
    name: editName(args), purpose: requiredString(args, "purpose"),
    ...(copy !== undefined ? { copy: [...(copy as string[])] } : {}), ...(bundle !== undefined ? { bundle } : {}), ...(revert !== undefined ? { revert } : {}),
  };
}

export function parseSubmitInput(args: Args): PluginEditSubmitInput {
  const reason = optionalString(args, "reason");
  if (reason !== undefined && reason.length > PLUGIN_EDIT_REVIEW_LIMITS.reasonChars) throw new ToolInputError(`reason 最长 ${PLUGIN_EDIT_REVIEW_LIMITS.reasonChars} 个字符。`);
  const evidence = parseEvidence(args.evidence);
  return { name: editName(args), summary: requiredString(args, "summary"), ...(reason !== undefined ? { reason } : {}), ...(evidence ? { evidence } : {}) };
}

function parseEvidence(value: unknown): PluginEditEvidence[] | undefined {
  if (value === undefined) return undefined;
  const wrong = new ToolInputError("evidence 要写成列表，每一项是 { text: 一句话, sessionId?: 会话 id }。");
  if (!Array.isArray(value)) throw wrong;
  if (value.length > PLUGIN_EDIT_REVIEW_LIMITS.evidenceItems) throw new ToolInputError(`evidence 最多 ${PLUGIN_EDIT_REVIEW_LIMITS.evidenceItems} 条。`);
  return value.map((item) => {
    if (item === null || typeof item !== "object" || Array.isArray(item)) throw wrong;
    const { text, sessionId } = item as Record<string, unknown>;
    if (typeof text !== "string" || text.trim() === "" || text.length > PLUGIN_EDIT_REVIEW_LIMITS.evidenceChars) throw new ToolInputError(`evidence 每一项的 text 要是 1 到 ${PLUGIN_EDIT_REVIEW_LIMITS.evidenceChars} 个字符的一句话。`);
    if (sessionId !== undefined && (typeof sessionId !== "string" || sessionId === "")) throw wrong;
    return { text, ...(sessionId !== undefined ? { sessionId } : {}) };
  });
}

export function parseDiscardInput(args: Args): PluginEditDiscardInput {
  return { name: editName(args), reason: requiredString(args, "reason") };
}

function editName(args: Args): string {
  const name = requiredString(args, "name");
  if (!/^[a-z0-9][a-z0-9-]{0,39}$/.test(name)) throw new ToolInputError(`修改名 "${name}" 不合法：只能用小写字母、数字和连字符，以字母或数字开头，最长 40 个字符，例如 weather-tool。`);
  return name;
}

function requiredString(args: Args, key: string): string {
  const value = args[key];
  if (typeof value !== "string" || value.trim() === "") throw new ToolInputError(`缺少 ${key}，或者它是空的。`);
  return value;
}

function optionalString(args: Args, key: string): string | undefined {
  const value = args[key];
  if (value === undefined) return undefined;
  if (typeof value !== "string" || value.trim() === "") throw new ToolInputError(`${key} 要是一个非空字符串。`);
  return value;
}

// ── Result text ──

const STACK_LINES = 40;

export function formatStart(result: StartEditResult): string {
  const lines = [
    result.existing ? `修改 ${result.record.name} 已经存在，返回它的现状。` : `已开始修改 ${result.record.name}。`,
    `worktree：${result.record.worktree}`,
    `基于提交：${result.record.baseCommit}`,
    `状态：${result.record.status}`,
  ];
  if (result.copied.length > 0) lines.push(`复制的文件：`, ...result.copied.map((file) => `  ${file}`));
  if (result.failure) lines.push("", "这个修改上次的失败：", ...formatFailures([result.failure]));
  lines.push("", `下一步：${result.nextStep}`);
  return lines.join("\n");
}

/** `修改名：` is what the approval card matches against the result notice's `taskId`. */
export function formatSubmit(name: string, result: SubmitResult): string {
  const lines = [`修改名：${name}`, `application: ${result.application}`];
  if (result.effective) lines.push(`effective: ${result.effective}`);
  if (result.purpose) lines.push(`目的：${result.purpose.replace(/\s+/g, (space) => space.includes("\n") ? " " : space)}`);
  if (result.commit) lines.push(`提交：${result.commit}`);
  if (result.summary) lines.push("改动：", ...result.summary.split("\n").map((line) => `  ${line}`));
  if (result.hostPlugins?.length) lines.push(`涉及的 Host 插件：${result.hostPlugins.join("、")}`);
  if (result.conflicts?.length) lines.push("冲突文件：", ...result.conflicts.map((file) => `  ${file}`));
  if (result.failures?.length) lines.push("", ...formatFailures(result.failures));
  lines.push("", `下一步：${result.nextStep}`);
  return lines.join("\n");
}

export function formatDiscard(name: string, result: DiscardResult): string {
  return [`已放弃修改 ${name}。`, `内容存在归档引用 ${result.archiveRef}（提交 ${result.commit}），harness_inspect 的 history 里能查到。`].join("\n");
}

/**
 * Each failure as "阶段 / 插件 / 文件:行:列 / 消息 / Host 的判断 / 下一步", the messages whole; the call stacks go
 * after all of them, at most 40 lines each.
 */
export function formatFailures(failures: readonly EditFailure[]): string[] {
  const lines: string[] = [`失败 ${failures.length} 条：`];
  failures.forEach((failure, index) => {
    lines.push(`${index + 1}. 阶段：${failure.stage}`);
    if (failure.pluginId) lines.push(`   插件：${failure.pluginId}`);
    if (failure.file) lines.push(`   位置：${failure.file}${failure.line !== undefined ? `:${failure.line}${failure.column !== undefined ? `:${failure.column}` : ""}` : ""}`);
    lines.push(`   消息：${failure.message}`);
    if (failure.judgement) lines.push(`   Host 的判断：${failure.judgement}`);
    lines.push(`   下一步：${failure.nextStep}`);
  });
  failures.forEach((failure, index) => {
    if (!failure.stack) return;
    lines.push("", `第 ${index + 1} 条的调用栈：`, ...stackLines(failure.stack));
  });
  return lines;
}

export function stackLines(stack: string): string[] {
  const lines = stack.split("\n");
  return lines.length > STACK_LINES ? [...lines.slice(0, STACK_LINES), `…（还有 ${lines.length - STACK_LINES} 行）`] : lines;
}

/** `harness_inspect` output: the view is plain data already (built from parsed JSON and git output), so it goes out as is. */
export function inspectOutput(result: InspectResult): unknown {
  return result;
}
