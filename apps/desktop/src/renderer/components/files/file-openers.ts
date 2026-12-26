import { useSyncExternalStore } from "react";
import type { FileOpeners } from "@actspace/shared";
import { eventsApi } from "../../api/events";
import { workspacesApi } from "../../api/workspaces";

/** 「打开方式」记忆在界面上的副本：首个订阅者出现时读一次，之后跟随主进程的变化事件。 */
const EMPTY: FileOpeners = Object.freeze({});
let openers: FileOpeners = EMPTY;
let dispose: (() => void) | null = null;
const listeners = new Set<() => void>();

function publish(next: FileOpeners) {
  openers = next;
  for (const listener of listeners) listener();
}

function start() {
  // 浏览器 / 测试环境可能没有这两个成员，按没有记忆处理。
  try {
    let changed = false;
    const off = eventsApi.fileOpenersChanged((next) => { changed = true; publish(next); });
    void workspacesApi.listFileOpeners().then((next) => { if (!changed) publish(next); }).catch(() => {});
    return off;
  } catch {
    return () => {};
  }
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  dispose ??= start();
  return () => { listeners.delete(listener); };
}

export function openerFor(path: string): { id: string; name: string } | undefined {
  const name = path.split(/[\\/]/).pop() ?? "";
  const dot = name.lastIndexOf(".");
  return dot > 0 ? openers[name.slice(dot + 1).toLowerCase()] : undefined;
}

export function useFileOpener(path: string): { id: string; name: string } | undefined {
  return useSyncExternalStore(subscribe, () => openerFor(path));
}

/** 测试用：回到未订阅状态。 */
export function resetFileOpeners(): void {
  dispose?.();
  dispose = null;
  openers = EMPTY;
}
