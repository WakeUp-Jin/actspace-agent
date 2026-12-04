import type { SourceAbortSignal, SourceHost, SourceRuntimeAccount } from "@actspace/shared";

/** 一个账号只有一个连接；配置变化先关旧连接，再用新配置启动。 */
export async function runAccounts(host: SourceHost, signal: SourceAbortSignal, connect: (account: SourceRuntimeAccount, signal: AbortSignal) => Promise<void>): Promise<void> {
  const running = new Map<string, { signature: string; controller: AbortController; done: Promise<void> }>();
  let queue = Promise.resolve();
  const sync = async () => {
    const config = host.configuration();
    const accounts = signal.aborted ? [] : config.accounts.filter(a => config.subscriptions.some(s => s.account === a.id));
    for (const [id, entry] of running) {
      const next = accounts.find(a => a.id === id);
      if (!next || entry.signature !== JSON.stringify(next)) {
        entry.controller.abort();
        await entry.done;
        running.delete(id);
      }
    }
    for (const account of accounts) {
      if (signal.aborted) break;
      if (running.has(account.id)) continue;
      const controller = new AbortController();
      const done = (async () => {
        while (!controller.signal.aborted) {
          host.report({ state: "connecting", accountId: account.id });
          try { await connect(account, controller.signal); }
          catch { if (!controller.signal.aborted) host.report({ state: "error", accountId: account.id, reason: "连接失败或已断开。请检查网络、账号和授权配置；10 秒后重试。" }); }
          if (!controller.signal.aborted) await waitForAbort(controller.signal, 10_000);
        }
        host.report({ state: "stopped", accountId: account.id });
      })();
      running.set(account.id, { signature: JSON.stringify(account), controller, done });
    }
  };
  const schedule = () => { queue = queue.then(sync); };
  const unsubscribe = host.onConfigurationChange(schedule);
  const abort = () => { for (const item of running.values()) item.controller.abort(); };
  signal.addEventListener("abort", abort, { once: true });
  try {
    await sync();
    if (!signal.aborted) await new Promise<void>(resolve => {
      const end = () => { signal.removeEventListener("abort", end); resolve(); };
      signal.addEventListener("abort", end, { once: true });
      if (signal.aborted) end();
    });
  } finally {
    unsubscribe();
    signal.removeEventListener("abort", abort);
    abort();
    await queue;
    abort();
    await Promise.all([...running.values()].map(item => item.done));
  }
}

export function waitForAbort(signal: AbortSignal, milliseconds?: number): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise(resolve => {
    const end = () => { clearTimeout(timer); signal.removeEventListener("abort", end); resolve(); };
    const timer = milliseconds === undefined ? undefined : setTimeout(end, milliseconds);
    signal.addEventListener("abort", end, { once: true });
  });
}
