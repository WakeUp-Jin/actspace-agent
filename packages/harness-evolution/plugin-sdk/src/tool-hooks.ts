import { onHook, type CordisContext } from "@actspace/cordis-adapter";
import type { ToolArgumentsPatch, ToolExecutePatch, ToolExecutePayload, ToolHooks, ToolPreExecutePayload } from "@actspace/tool-runtime";

export type { ToolArgumentsPatch, ToolExecutePatch, ToolExecutePayload, ToolHooks, ToolPreExecutePayload };

// 工具运行时的三个干预点。监听器收到 `(payload, next)`：调用 `next()` 拿到内置结果，改过再返回；不调用 `next()` 就是整个替换。
// 返回注销函数；插件停用时监听器也会自动撤掉。

/** 工具参数通过 schema 校验之后、权限判定之前。返回 `{ args }` 可以换掉参数，新参数会重新校验。 */
export function onToolPreExecute(ctx: CordisContext, listener: ToolHooks["tools/pre-execute"]): () => void {
  return onHook(ctx, "tools/pre-execute", listener);
}

/** 审批通过、工具体要执行时。`payload.execute` 是原来的入口，返回 `{ execute }` 可以包住或替换它。 */
export function onToolExecute(ctx: CordisContext, listener: ToolHooks["tools/execute"]): () => void {
  return onHook(ctx, "tools/execute", listener);
}

/** 工具体结束之后，修饰输出。`status` 和 `failure` 以工具体的为准，改了不生效。 */
export function onToolPostExecute(ctx: CordisContext, listener: ToolHooks["tools/post-execute"]): () => void {
  return onHook(ctx, "tools/post-execute", listener);
}
