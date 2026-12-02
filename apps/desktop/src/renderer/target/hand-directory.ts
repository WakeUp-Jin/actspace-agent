import { useCallback, useSyncExternalStore } from "react";
import type { RemoteHandView } from "@actspace/shared";
import type { HandOrigin } from "@actspace/shared/host-protocol";
import { eventsApi } from "../api/events";
import { hostsApi } from "../api/hosts";

// 服务器的「手 / Agent」视图（`hosts.handList` + `events.hostHandsChanged`）。
// 设置页的服务器列表、运行位置菜单（过滤掉手）、工具行与审批卡的服务器标签都读它。
// 和 host-directory 一样：第一个消费者挂上时读一次并订阅事件，最后一个退订时释放。

export type HandDirectorySource = {
  list(): Promise<RemoteHandView[]>;
  onChanged(listener: (views: RemoteHandView[]) => void): () => void;
};

export interface HandDirectory {
  getSnapshot(): readonly RemoteHandView[];
  subscribe(listener: () => void): () => void;
  /** 立刻重新读一次（添加服务器之后用）。 */
  refresh(): Promise<readonly RemoteHandView[]>;
}

const EMPTY: readonly RemoteHandView[] = [];

export function createHandDirectory(source: HandDirectorySource): HandDirectory {
  const listeners = new Set<() => void>();
  let snapshot: readonly RemoteHandView[] = EMPTY;
  let release: (() => void) | null = null;
  // 每次释放加一；事件推送一次加一。读取期间收到事件时，读到的旧结果作废。
  let epoch = 0;
  let pushes = 0;

  const set = (views: readonly RemoteHandView[]) => {
    snapshot = views;
    for (const listener of [...listeners]) listener();
  };

  const read = async (): Promise<readonly RemoteHandView[]> => {
    const startedIn = epoch, pushesBefore = pushes;
    try {
      const views = await source.list();
      if (startedIn !== epoch || pushes !== pushesBefore) return snapshot;
      set(views);
      return views;
    } catch (error) {
      // 清单读不到时设置页仍能按连接列表显示服务器，只是没有手 / Agent 标签和工具清单。
      console.error("Failed to list remote hands", error);
      return snapshot;
    }
  };

  const start = () => {
    release = source.onChanged((views) => { pushes += 1; set(views); });
    void read();
  };

  return {
    getSnapshot: () => snapshot,
    subscribe(listener) {
      listeners.add(listener);
      if (listeners.size === 1) start();
      let active = true;
      return () => {
        if (!active) return;
        active = false;
        listeners.delete(listener);
        if (listeners.size > 0 || !release) return;
        const done = release;
        release = null;
        epoch += 1;
        snapshot = EMPTY;
        done();
      };
    },
    refresh: read,
  };
}

export const handDirectory = createHandDirectory({
  list: () => hostsApi.handList(),
  onChanged: (listener) => eventsApi.hostHandsChanged(listener),
});

const subscribe = (listener: () => void) => handDirectory.subscribe(listener);

/** 全部服务器的视图。 */
export function useHandViews(): readonly RemoteHandView[] {
  return useSyncExternalStore(subscribe, handDirectory.getSnapshot, handDirectory.getSnapshot);
}

/** 选取一部分；selector 要返回快照里已有的引用或原始值。 */
export function useHandDirectory<T>(selector: (views: readonly RemoteHandView[]) => T): T {
  const getSnapshot = useCallback(() => selector(handDirectory.getSnapshot()), [selector]);
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/** 这个服务器是手：它不是运行位置，只在本机会话里当工具用。读不到视图时按「不是」处理（旧服务器都是完整 Agent）。 */
export function isHandView(view: RemoteHandView | undefined): boolean {
  return view?.role === "hand";
}

/**
 * 一次远端调用显示哪台服务器的名字。
 * - 执行中的行，`origin.serverName` 是代理工具的前缀；完成后的行是服务器名。两者都用手视图换成显示名，换不到就用原值。
 * - 没有 `serverId`（从代理工具名拆出来的）只在前缀对得上某个服务器时才算，避免把本机工具名里的 `__` 当成服务器。
 */
export function resolveServerName(origin: HandOrigin, views: readonly RemoteHandView[]): string | null {
  const view = views.find((item) => (origin.serverId && item.hostId === origin.serverId) || item.prefix === origin.serverName || item.name === origin.serverName);
  if (view) return view.name;
  return origin.serverId ? origin.serverName : null;
}
