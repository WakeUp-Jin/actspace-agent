import { useRef, useSyncExternalStore } from "react";
import { spaceStoreOf } from "../model/space-store-registry";
import type { SpaceModel } from "../model/space-store";

/**
 * 只订阅 Space 数据的一小块：选出来的值没变（`equal` 判相等）就不重画。
 * 对话里的卡片很多，不能每次成员状态、看板一动就全体重画，所以卡片都走它而不是整个 `useSpaceModel`。
 * `select` 每次渲染可以是新函数，但同样的数据必须选出相等的值。
 */
export function useSpaceSlice<T>(spaceId: string, select: (model: SpaceModel) => T, equal: (a: T, b: T) => boolean = Object.is): T {
  const store = spaceStoreOf(spaceId);
  const cache = useRef<{ value: T } | null>(null);
  const read = (): T => {
    const next = select(store.getState());
    if (!cache.current || !equal(cache.current.value, next)) cache.current = { value: next };
    return cache.current.value;
  };
  return useSyncExternalStore(store.subscribe, read, read);
}

export const jsonEqual = <T,>(a: T, b: T): boolean => a === b || JSON.stringify(a) === JSON.stringify(b);
