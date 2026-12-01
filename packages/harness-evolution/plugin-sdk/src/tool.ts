import { requireService, type CordisContext } from "@actspace/cordis-adapter";
import {
  TOOL_RUNTIME_SERVICE,
  type JsonSchema,
  type ToolBodyResult,
  type ToolConcurrency,
  type ToolDefinition,
  type ToolEffect,
  type ToolExecutionContext,
  type ToolMode,
  type ToolPermissionContract,
  type ToolRegistrationHandle,
} from "@actspace/tool-runtime";
import type { RuntimeJsonValue } from "@actspace/shared/runtime-v2";

export type { ToolBodyResult, ToolDefinition, ToolEffect, ToolExecutionContext, ToolMode, ToolPermissionContract, ToolRegistrationHandle };

/** 工具参数：已经按 `inputSchema` 校验过。 */
export type ToolArguments = Readonly<Record<string, RuntimeJsonValue>>;

/**
 * 工具的权限。
 * - `"ask"`（默认）：每次调用都向用户确认，确认不能记成长期授权。没声明权限的自写工具就是这样。
 * - `"allow"`：每次调用都放行。只用于不碰文件、进程和网络的纯计算工具。
 * - 对象：自己的 `ToolPermissionContract`，和内置工具一样提取资源再判定。
 */
export type ToolPermissionInput = "ask" | "allow" | ToolPermissionContract;

export type ToolInput = {
  /** 工具所属的插件 id，必须以 `custom.` 开头：自写插件包里写 `custom.<包名>`。 */
  readonly pluginId: string;
  /** 模型调用时用的名字，只能是字母、数字、下划线和短横线。 */
  readonly name: string;
  readonly description: string;
  /** 参数的 JSON Schema。 */
  readonly inputSchema: JsonSchema;
  /** 工具体。返回字符串等于一段文本输出；要失败、带产物或带细节时返回 `ToolBodyResult`。 */
  readonly execute: (args: ToolArguments, context: ToolExecutionContext) => Promise<ToolBodyResult | string> | ToolBodyResult | string;
  /** 工具会用到的 Host 能力，默认没有。 */
  readonly effects?: readonly ToolEffect[];
  /** 在哪些模式里可见，默认只有 `agent`。 */
  readonly modes?: readonly ToolMode[];
  /** 默认 `exclusive`：同一批调用里独占执行。 */
  readonly concurrency?: ToolConcurrency;
  /** 参数里要在记录中遮住的字段路径，例如 `/token`。 */
  readonly sensitiveArgumentPaths?: readonly string[];
  /** 工具定义的版本标签，默认 1；只用于展示和记录，不决定修改何时生效。 */
  readonly definitionVersion?: number;
  readonly permission?: ToolPermissionInput;
  /** 返回 false 时对模型隐藏这个工具；同步、O(1)。 */
  readonly visible?: () => boolean;
};

const ASK_EVERY_CALL = (name: string): ToolPermissionContract => ({
  extractResources: () => [],
  evaluate: () => ({ kind: "ask", reason: `自写工具 ${name} 每次调用都需要你确认`, risk: "medium", reusable: false }),
});

const ALLOW: ToolPermissionContract = { extractResources: () => [], evaluate: () => ({ kind: "allow" }) };

/** 把 `ToolPermissionInput` 变成运行时认识的权限契约。 */
export function toolPermission(name: string, permission: ToolPermissionInput = "ask"): ToolPermissionContract {
  if (permission === "ask") return ASK_EVERY_CALL(name);
  if (permission === "allow") return ALLOW;
  return permission;
}

/** 文本形式的工具结果。`summary` 是给用户看的一行，缺省取文本的第一行。 */
export function toolText(text: string, summary?: string): ToolBodyResult {
  return { status: "completed", modelOutput: [{ type: "text", text }], summary: summary ?? firstLine(text) };
}

/** 失败的工具结果：模型看到 `message`，用户看到失败。`code` 是你自己定的错误码，`retryable` 默认 false。 */
export function toolError(code: string, message: string, options: { readonly retryable?: boolean } = {}): ToolBodyResult {
  return {
    status: "failed",
    modelOutput: [{ type: "text", text: message }],
    summary: firstLine(message),
    failure: { code, message, retryable: options.retryable ?? false },
  };
}

function firstLine(text: string): string {
  const line = text.split("\n", 1)[0] ?? "";
  return line.length > 120 ? `${line.slice(0, 117)}...` : line;
}

/** 工具的完整写法：只是给 `ToolInput` 加上类型检查，原样返回，再交给 `registerTool`。 */
export function defineTool(input: ToolInput): ToolInput {
  return input;
}

/** 插件入口 `apply(ctx, config)` 的类型。 */
export type PluginApply<TConfig = unknown> = (ctx: CordisContext, config: TConfig) => void | Promise<void>;

/** 给插件入口加上类型检查，原样返回：`export const apply = definePlugin<Config>((ctx, config) => { ... })`。 */
export function definePlugin<TConfig = unknown>(apply: PluginApply<TConfig>): PluginApply<TConfig> {
  return apply;
}

/**
 * 给会话注册一个工具，插件停用时自动注销。要求插件的清单里 `injects` 了 `tools.runtime`。
 * 没声明权限时每次调用都要确认；工具名重复、名字不合法时抛错，错误里写明哪个工具。
 */
export function registerTool(ctx: CordisContext, input: ToolInput): ToolRegistrationHandle {
  const tools = requireService(ctx, TOOL_RUNTIME_SERVICE, `registerTool(${input.name})`);
  const handle = tools.register({
    definition: {
      abiVersion: 2,
      pluginId: input.pluginId,
      name: input.name,
      definitionVersion: input.definitionVersion ?? 1,
      description: input.description,
      inputSchema: input.inputSchema,
      effects: input.effects ?? [],
      modes: input.modes ?? ["agent"],
      concurrency: input.concurrency ?? "exclusive",
      sensitiveArgumentPaths: input.sensitiveArgumentPaths ?? [],
      resultSchemaVersion: 1,
    },
    executor: {
      async execute(args, context) {
        const result = await input.execute(args, context);
        return typeof result === "string" ? toolText(result) : result;
      },
    },
    permission: toolPermission(input.name, input.permission),
    ...(input.visible ? { visible: input.visible } : {}),
  });
  ctx.effect?.(() => () => handle.dispose(), `tool.${input.name}`);
  return handle;
}
