import type { DiscardResult, EditFailure, StartEditResult, SubmitResult } from "@actspace/harness-repo";
import { PLUGIN_EDIT_REVIEW_LIMITS, type PluginEditEvidence } from "@actspace/shared/runtime-v2";
import { pluginEditText } from "./texts.js";
import type { ContextTextGetter } from "@actspace/shared";
import type { InspectInput, InspectQuery, InspectResult } from "./inspect-types.js";

/** `plugin_edit_start` input as the tool receives it; the Host adds the calling Session. */
export type PluginEditStartInput = { name: string; purpose: string; copy?: string[]; bundle?: string; revert?: string };
/** `reason` and `evidence` are for a passive edit (a Harness engineer's run); the Host requires them there and also preserves them for an active edit. */
export type PluginEditSubmitInput = { name: string; summary: string; reason?: string; evidence?: PluginEditEvidence[]; replay?: string[] };
export type PluginEditDiscardInput = { name: string; reason: string };

/** A tool argument the Host refuses before doing anything. Recognised by `name`. */
export class ToolInputError extends Error {
  override readonly name = "ToolInputError" as const;
}

export const PLUGIN_EDIT_TOOL_NAMES = ["harness_inspect", "plugin_edit_start", "plugin_edit_submit", "plugin_edit_discard"] as const;
export type PluginEditToolName = (typeof PLUGIN_EDIT_TOOL_NAMES)[number];

const NAME = { type: "string", pattern: "^[a-z0-9][a-z0-9-]{0,39}$", description: "修改名：小写字母、数字、连字符，最长 40 个字符。" } as const;
const QUERIES: readonly InspectQuery[] = ["entries", "plugins", "runtime", "edits", "history", "context"];

/** Definitions of the four tools (design V1-04 §1–5): description and input schema. */
export const PLUGIN_EDIT_TOOLS: Record<PluginEditToolName, { description: string; inputSchema: Record<string, unknown> }> = {
  harness_inspect: {
    description: "查询 Harness 现在运行成什么样。只读。不带参数返回概览。query 可以填：plugins（插件树：profile → 插件包 → 插件，带状态、依赖、生效时机；再带 plugin 返回某个插件的配置、清单和源码位置）、runtime（路径、已批准的提交、这次启动的情况）、entries（运行中的完整条目表）、edits（进行中的修改，和 harnessUsers，即正在使用 Harness 的数量）、history（最近的提交和放弃的修改）、context（文本登记表：每个文本条目的默认文本、摘要、别的包做过的追加和覆盖、最终文本，以及常驻用量；可以带 entry）。改插件之前先读 actspace-docs skill。",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", enum: [...QUERIES], description: "查询项。不填返回概览。" },
        entry: { type: "string", description: "文本条目的 id 或前缀，例如 tool/ 或 tool/read_file/description。前缀返回这一类条目的列表，完整的 id 返回默认文本、摘要和最终文本。只和 query: context 一起用。" },
        plugin: { type: "string", description: "插件 id（内置插件的条目 id，或者 插件包/插件文件夹）。只和 query: plugins 一起用。" },
      },
      additionalProperties: false,
    },
  },
  plugin_edit_start: {
    description: "开始一次插件修改：Host 从 main 开一个 worktree，返回它的路径。之后在这个目录里写文件，再用 plugin_edit_submit 提交。只在用户要求新增、修改或删除插件时使用。同名的修改已经存在时返回它的现状。只改文本（系统提示词、工具说明、Skill 等）时不用复制插件：在 worktree 的 bundles/<包名>/context/ 下写文件，写法见 actspace-docs 的 references/context.md。",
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
        replay: { type: "array", maxItems: 3, items: { type: "string", minLength: 1 }, description: "被动修改可选：这次修改想解决的问题是在哪几个会话里发现的，填会话 id，最多 3 个。Host 会把这些会话的第一条消息在当前版本和候选版本上各跑一遍，比较问题还在不在。主动修改忽略这一项。" },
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
  const entry = optionalString(args, "entry");
  if (entry !== undefined && query !== "context") throw new ToolInputError(`entry 只能和 query: "context" 一起用，现在 query 是 ${query ?? "没填"}。`);
  if (query !== undefined && !QUERIES.includes(query as InspectQuery)) throw new ToolInputError(`query 只能是 ${QUERIES.join("、")}，或者不填。`);
  if (plugin !== undefined && query !== "plugins") throw new ToolInputError("plugin 只能和 query: \"plugins\" 一起用。");
  return { ...(query !== undefined ? { query: query as InspectQuery } : {}), ...(plugin !== undefined ? { plugin } : {}), ...(entry !== undefined ? { entry } : {}) };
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
  const replay = args.replay;
  if (replay !== undefined && (!Array.isArray(replay) || replay.length > 3 || replay.some(id => typeof id !== "string" || !id.trim()))) throw new ToolInputError(Array.isArray(replay) && replay.length > 3 ? `replay 最多 3 个会话 id，现在写了 ${replay.length} 个。` : "replay 要写成会话 id 的列表，每一项是非空字符串，最多 3 个。");
  return { name: editName(args), summary: requiredString(args, "summary"), ...(reason !== undefined ? { reason } : {}), ...(evidence ? { evidence } : {}), ...(replay !== undefined ? { replay: replay as string[] } : {}) };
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

export function formatStart(result: StartEditResult, getText?: ContextTextGetter): string {
  // An Agent's edit is stored under a namespaced key; the model knows it by the name it gave.
  const name = result.record.displayName ?? result.record.name;
  const lines = [
    result.existing ? `修改 ${name} 已经存在，返回它的现状。` : `已开始修改 ${name}。`,
    `worktree：${result.record.worktree}`,
    `基于提交：${result.record.baseCommit}`,
    `状态：${result.record.status}`,
  ];
  if (result.copied.length > 0) lines.push(`复制的文件：`, ...result.copied.map((file) => `  ${file}`));
  if (result.failure) lines.push("", "这个修改上次的失败：", ...formatFailures([result.failure]));
  lines.push("", `下一步：${result.nextStep}`);
  return pluginEditText("start", { headline: lines[0]!, worktree: result.record.worktree, baseCommit: result.record.baseCommit, status: result.record.status, details: lines.slice(4, -2).length ? `\n${lines.slice(4, -2).join("\n")}` : "", nextStep: `${result.nextStep} 只改文本（系统提示词、工具说明、Skill 等）时不用复制插件：在 bundles/<包名>/context/ 下写文件，写法见 actspace-docs 的 references/context.md。` }, getText);
}

/** `修改名：` is what the approval card matches against the result notice's `taskId`. */
export function formatSubmit(name: string, result: SubmitResult, getText?: ContextTextGetter): string {
  const lines = [`修改名：${name}`, `application: ${result.application}`];
  if (result.effective) lines.push(`effective: ${result.effective}`);
  if (result.purpose) lines.push(`目的：${result.purpose.replace(/\s+/g, (space) => space.includes("\n") ? " " : space)}`);
  if (result.commit) lines.push(`提交：${result.commit}`);
  if (result.summary) lines.push("改动：", ...result.summary.split("\n").map((line) => `  ${line}`));
  if (result.hostPlugins?.length) lines.push(`涉及的 Host 插件：${result.hostPlugins.join("、")}`);
  if (result.conflicts?.length) lines.push("冲突文件：", ...result.conflicts.map((file) => `  ${file}`));
  if (result.failures?.length) lines.push("", ...formatFailures(result.failures));
  lines.push("", `下一步：${result.nextStep}`);
  return pluginEditText("submit", { name, application: result.application, details: lines.slice(2, -2).length ? `\n${lines.slice(2, -2).join("\n")}` : "", nextStep: result.nextStep }, getText);
}

export function formatDiscard(name: string, result: DiscardResult, getText?: ContextTextGetter): string {
  return pluginEditText("discard", { name, archiveRef: result.archiveRef, commit: result.commit }, getText);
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
