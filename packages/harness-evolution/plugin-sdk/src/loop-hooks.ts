import { onHook, type CordisContext } from "@actspace/cordis-adapter";
import type {
  AgentLoopHooks, AgentPreStepPayload, AgentRequestErrorPayload, AgentRequestPayload, AgentRequestPlan, AgentRequestRecovery,
  AgentStepMetadata, AgentTurnStoppingPayload, LlmStreamPayload,
} from "@actspace/agent-loop";

export type {
  AgentLoopHooks, AgentPreStepPayload, AgentRequestErrorPayload, AgentRequestPayload, AgentRequestPlan, AgentRequestRecovery,
  AgentStepMetadata, AgentTurnStoppingPayload, LlmStreamPayload,
};

// Loop 的五个干预点。监听器抛错时：`llm/stream` 按这次请求失败处理，其余四个让这一轮失败。
// 返回注销函数；插件停用时监听器也会自动撤掉。

/** 一个 Step 记下 `step/start` 之前。返回的字段写进 `step/start` 的 `metadata`。 */
export function onAgentPreStep(ctx: CordisContext, listener: AgentLoopHooks["agent/pre-step"]): () => void {
  return onHook(ctx, "agent/pre-step", listener);
}

/** 上下文组装好、请求还没准备时。返回 `{ messages, tools, routeId, model }` 里的任意几项来改这次请求。 */
export function onAgentRequest(ctx: CordisContext, listener: AgentLoopHooks["agent/request"]): () => void {
  return onHook(ctx, "agent/request", listener);
}

/** 请求准备好、还没发给 Provider 时。不调用 `next()` 而直接返回自己的流，Provider 就不会被调用。 */
export function onLlmStream(ctx: CordisContext, listener: AgentLoopHooks["llm/stream"]): () => void {
  return onHook(ctx, "llm/stream", listener);
}

/** 一次请求失败之后、决定要不要重试之前。返回 `{ kind: "abort" }` 或 `{ kind: "retry", delayMs }`。 */
export function onAgentRequestError(ctx: CordisContext, listener: AgentLoopHooks["agent/request-error"]): () => void {
  return onHook(ctx, "agent/request-error", listener);
}

/** 一轮即将结束时。Loop 不读返回值：返回 null、false、undefined 以外的值只会让后面的监听器不再被调用。 */
export function onTurnStopping(ctx: CordisContext, listener: AgentLoopHooks["agent/turn-stopping"]): () => void {
  return onHook(ctx, "agent/turn-stopping", listener);
}
