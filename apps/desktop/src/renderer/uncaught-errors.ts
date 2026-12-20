/**
 * 没接住的异常和 Promise 拒绝，浏览器报到控制台的那一条只有一行消息。
 * 主进程把控制台的 error 输出记进日志（`main/renderer-error-log.ts`），拿到的也只有这一行，所以这里把堆栈再打一条。
 */
export function reportUncaughtErrors(target: Pick<Window, "addEventListener" | "removeEventListener"> = window): () => void {
  const onError = (event: ErrorEvent) => reportStack("[uncaught]", event.error);
  const onRejection = (event: PromiseRejectionEvent) => reportStack("[unhandled rejection]", event.reason);
  target.addEventListener("error", onError);
  target.addEventListener("unhandledrejection", onRejection);
  return () => {
    target.removeEventListener("error", onError);
    target.removeEventListener("unhandledrejection", onRejection);
  };
}

function reportStack(label: string, error: unknown): void {
  if (error instanceof Error && error.stack) console.error(label, error.stack);
}
