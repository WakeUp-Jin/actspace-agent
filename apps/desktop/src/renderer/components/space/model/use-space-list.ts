import { useCallback, useSyncExternalStore } from "react";
import { spaceListStore, type SpaceListState } from "./space-list-store";

/** 左栏 Space 列表：先给现状、之后实时。加载中和读取失败用 `status` 区分，`retry` 重连。 */
export function useSpaceList(): SpaceListState & { readonly retry: () => void } {
  const state = useSyncExternalStore(spaceListStore.subscribe, spaceListStore.getState, spaceListStore.getState);
  return { ...state, retry: useCallback(() => spaceListStore.retry(), []) };
}
