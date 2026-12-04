import { useCallback, useEffect, useMemo, useSyncExternalStore } from "react";
import { createSpaceStore, type SpaceLiveEvent, type SpaceModel, type SpaceStore } from "./space-store";

/**
 * 每个 Space 一份仓库。第一个使用者订阅时才向后端要现状，最后一个使用者走掉就退订（仓库随之回到初始）。
 * 同一个 Space 的标签栏、对话、右栏、输入区拿到的是同一个对象。
 */
const stores = new Map<string, SpaceStore>();

export function spaceStoreOf(spaceId: string): SpaceStore {
  let store = stores.get(spaceId);
  if (!store) {
    store = createSpaceStore(spaceId);
    stores.set(spaceId, store);
  }
  return store;
}

/** 测试用：丢掉所有仓库。 */
export function resetSpaceStores(): void {
  stores.clear();
}

const IDLE_MODEL: SpaceModel = createSpaceStore("").getState();
const noopSubscribe = () => () => {};

/** 一个 Space 的实时数据。`spaceId` 为 null 时不订阅，给初始值。 */
export function useSpaceModel(spaceId: string | null): SpaceModel {
  const store = useMemo(() => (spaceId ? spaceStoreOf(spaceId) : null), [spaceId]);
  return useSyncExternalStore(store ? store.subscribe : noopSubscribe, store ? store.getState : () => IDLE_MODEL, () => IDLE_MODEL);
}

/** 仓库的操作（重读、翻页、改状态）。`spaceId` 为 null 时是空操作。 */
export function useSpaceStoreActions(spaceId: string | null): SpaceStore | null {
  return useMemo(() => (spaceId ? spaceStoreOf(spaceId) : null), [spaceId]);
}

/** 订阅一个 Space 的实时事件（不进状态）：星点飞行、自动开标签。 */
export function useSpaceLive(spaceId: string | null, listener: (event: SpaceLiveEvent) => void): void {
  const handler = useCallback(listener, [listener]);
  useEffect(() => (spaceId ? spaceStoreOf(spaceId).onLive(handler) : undefined), [spaceId, handler]);
}
