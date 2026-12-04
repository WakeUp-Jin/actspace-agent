import { SpaceCallError, type SpaceCallResult, type Unsubscribe } from "@actspace/shared";

/**
 * 拆开主进程返回的结果信封：成功给值，失败抛 `SpaceCallError`（带 `code`，界面用 `isSpaceCallError(error, "ARCHIVED")` 判断）。
 * `agents`、`spaces`、`subscriptions` 三个域的每个调用都走它。
 */
export async function unwrapSpaceCall<T>(pending: Promise<SpaceCallResult<T>>): Promise<T> {
  const result = await pending;
  if (result.ok) return result.value;
  throw new SpaceCallError(result.code, result.message);
}

/** 订阅一路推送时的回调。`onSnapshot` 可能被调用多次：第一次是现状，之后每次 Host 重启都会再给一次，收到就整体替换。 */
export type SpaceWatchHandlers<Snapshot, Change> = {
  onSnapshot(snapshot: Snapshot): void;
  /** 现状之后的变化。可能重复现状里已有的内容（先订阅、后读现状），按 id 或顺序号幂等处理。 */
  onChange(change: Change): void;
  /** 取现状失败（例如 Host 还没起来）。订阅仍在：Host 起来后会收到重读通知，自动重试，之后走 `onSnapshot`。 */
  onError?(error: unknown): void;
};

type PushOf<Change> = { readonly type: "change"; readonly change: Change } | { readonly type: "resync" };

/** 同一个主进程订阅可以被几个界面同时用：主进程只有「开/关」，所以按 key 计数，最后一个退订才真正关。 */
const references = new Map<string, number>();

/**
 * 一路「现状 + 推送」订阅：先挂事件监听、再取现状；现状回来之前的事件先攒着，现状交给 `onSnapshot` 后按序补给 `onChange`。
 * 收到 `resync`（Host 重启后订阅换了）就重取现状。返回取消函数（退订事件，并在最后一个使用者退出时通知主进程停推）。
 */
export function startSpaceWatch<Snapshot, Change>(options: {
  readonly key: string;
  readonly listen: (listener: (push: PushOf<Change>) => void) => Unsubscribe;
  readonly start: () => Promise<Snapshot>;
  readonly stop: () => Promise<unknown>;
  readonly handlers: SpaceWatchHandlers<Snapshot, Change>;
}): Unsubscribe {
  const { handlers } = options;
  let active = true;
  let epoch = 0;
  let buffer: Change[] | null = null;
  references.set(options.key, (references.get(options.key) ?? 0) + 1);

  const load = async (): Promise<void> => {
    const mine = ++epoch;
    buffer = [];
    try {
      const snapshot = await options.start();
      if (!active || mine !== epoch) return;
      const pending = buffer;
      buffer = null;
      handlers.onSnapshot(snapshot);
      for (const change of pending) handlers.onChange(change);
    } catch (error) {
      if (!active || mine !== epoch) return;
      // 失败后新来的事件直接交给界面：它没有现状可对照，但订阅还在，resync 来了会重读。
      buffer = null;
      handlers.onError?.(error);
    }
  };

  const stopListening = options.listen((push) => {
    if (!active) return;
    if (push.type === "resync") {
      void load();
      return;
    }
    if (buffer) buffer.push(push.change);
    else handlers.onChange(push.change);
  });
  void load();

  return () => {
    if (!active) return;
    active = false;
    stopListening();
    const remaining = (references.get(options.key) ?? 1) - 1;
    if (remaining > 0) {
      references.set(options.key, remaining);
      return;
    }
    references.delete(options.key);
    void options.stop().catch(() => undefined);
  };
}
