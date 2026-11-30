import { containNotification, emitNotification, type AgentNotification, type CordisContext } from "@actspace/cordis-adapter";

export type { AgentNotification };

/** 监听器收到事件的 payload。通知只用来观察，监听器的返回值被忽略。 */
export type NotificationListener = (payload: Record<string, unknown>) => unknown;

/**
 * 观察通知事件，例如 `tools/result`、`agent/status`、`agent/error`、`session/event`、`llm/chunk`。
 * 监听器出错或返回被拒绝的 Promise 时只记一条日志，不影响发出事件的一方，也不影响别的监听器。
 * 返回注销函数；插件停用时监听器也会自动撤掉。
 */
export function onNotification(ctx: CordisContext, type: AgentNotification | (string & {}), listener: NotificationListener): () => void {
  if (ctx.on === undefined) throw new Error(`Cannot listen to ${type}: this context does not register listeners.`);
  const dispose = ctx.on(type, containNotification(ctx, (payload: unknown) => listener((payload ?? {}) as Record<string, unknown>)));
  return () => { if (typeof dispose === "function") dispose(); };
}

/** 发出一个通知事件。同步返回，观察者各自处理自己的异步工作。 */
export function notify(ctx: CordisContext, type: AgentNotification | (string & {}), payload: Record<string, unknown>): void {
  emitNotification(ctx, type, payload);
}
