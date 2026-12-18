import { Worker } from "node:worker_threads";
import type { BackgroundTaskHost } from "@actspace/background-tasks";
import { redactToolText } from "@actspace/tool-runtime";

export type Subscription = { pattern: string; reason: string; debounceMs?: number };

// Keep model-provided regular expressions off the Host thread. The worker handles one bounded batch at a time.
const program = [
  'const { parentPort, workerData } = require("node:worker_threads");',
  'const pattern = new RegExp(workerData);',
  'parentPort.on("message", lines => parentPort.postMessage(lines.find(line => pattern.test(line))));',
].join("\n");

export function monitor(subscription: Subscription, taskId: string, host: BackgroundTaskHost) {
  const worker = new Worker(program, { eval: true, workerData: subscription.pattern });
  let active = false, closed = false, stopped = false;
  let rest = "", pending: string | undefined, last = 0;
  let queue: string[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  const reason = redactToolText(subscription.reason);
  function close() {
    if (closed) return;
    closed = true;
    clearTimeout(timer);
    void worker.terminate();
  }
  function report() {
    if (!active) return;
    if (stopped) void host.notifySubscriptionStopped(taskId, "PowerShell output matching stopped: " + reason).catch(() => {});
    if (pending && Date.now() - last >= Math.max(5_000, subscription.debounceMs ?? 0)) {
      last = Date.now();
      void host.notifyOutputMatch(taskId, "PowerShell output matched: " + reason, redactToolText(pending)).catch(() => {});
    }
    pending = undefined;
  }
  function stop() {
    if (closed) return;
    close();
    stopped = true;
    report();
  }
  function send() {
    if (timer || !queue.length || closed) return;
    timer = setTimeout(stop, 5_000);
    worker.postMessage(queue);
    queue = [];
  }
  worker.on("error", stop).on("exit", stop).on("message", (line?: string) => {
    if (closed) return;
    clearTimeout(timer);
    timer = undefined;
    pending ??= line;
    report();
    send();
  });
  return {
    close,
    attach() { active = true; report(); },
    push(text: string) {
      if (closed) return;
      const lines = (rest + text).split(/\r?\n/);
      rest = (lines.pop() ?? "").slice(0, 4_000);
      for (const line of lines) queue.push(line.slice(0, 4_000));
      if (queue.length > 10_000) queue = queue.slice(-10_000);
      send();
    },
  };
}
