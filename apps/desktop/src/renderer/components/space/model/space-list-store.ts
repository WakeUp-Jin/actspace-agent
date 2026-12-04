import type { SpaceListChange, SpaceSummary, Unsubscribe } from "@actspace/shared";
import { watchSpaceList } from "../../../api/spaces";
import type { SpaceWatchHandlers } from "../../../api/space-call";

/** 左栏的 Space 列表（含已归档）。一个窗口一份：多个组件共用同一路推送，最后一个卸载才退订。 */
export type SpaceListState =
  | { readonly status: "loading"; readonly spaces: readonly SpaceSummary[] }
  | { readonly status: "error"; readonly spaces: readonly SpaceSummary[]; readonly message: string }
  | { readonly status: "ready"; readonly spaces: readonly SpaceSummary[] };

type Watch = (handlers: SpaceWatchHandlers<SpaceSummary[], SpaceListChange>) => Unsubscribe;

/** 按 id 幂等合并一条列表变化：推送可能和现状重复。 */
export function applySpaceListChange(spaces: readonly SpaceSummary[], change: SpaceListChange): readonly SpaceSummary[] {
  switch (change.type) {
    case "removed":
      return spaces.some((space) => space.id === change.id) ? spaces.filter((space) => space.id !== change.id) : spaces;
    case "added":
    case "updated": {
      const index = spaces.findIndex((space) => space.id === change.summary.id);
      if (index < 0) return [...spaces, change.summary];
      const next = spaces.slice();
      next[index] = change.summary;
      return next;
    }
  }
}

export type SpaceListStore = {
  getState(): SpaceListState;
  subscribe(listener: () => void): () => void;
  retry(): void;
};

export function createSpaceListStore(watch: Watch = watchSpaceList): SpaceListStore {
  let state: SpaceListState = { status: "loading", spaces: [] };
  const listeners = new Set<() => void>();
  let stop: Unsubscribe | null = null;

  const set = (next: SpaceListState) => {
    state = next;
    for (const listener of listeners) listener();
  };
  const start = () => {
    stop = watch({
      onSnapshot: (snapshot) => set({ status: "ready", spaces: snapshot }),
      onChange: (change) => {
        const spaces = applySpaceListChange(state.spaces, change);
        if (spaces !== state.spaces) set({ status: state.status === "error" ? "ready" : state.status, spaces });
      },
      onError: (error) => set({ status: "error", spaces: state.spaces, message: error instanceof Error && error.message ? error.message : "请稍后重试。" }),
    });
  };
  return {
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener);
      if (listeners.size === 1 && stop === null) start();
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0 && stop) {
          stop();
          stop = null;
          state = { status: "loading", spaces: [] };
        }
      };
    },
    retry() {
      if (!stop) return;
      stop();
      set({ status: "loading", spaces: state.spaces });
      start();
    },
  };
}

export const spaceListStore: SpaceListStore = createSpaceListStore();

/** 创建时间从旧到新（后端顺序不保证）。 */
export function sortSpaces(spaces: readonly SpaceSummary[]): SpaceSummary[] {
  return [...spaces].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

/** 第一个没归档的 Space（删除、归档后「切到哪里」）。 */
export function firstActiveSpace(spaces: readonly SpaceSummary[], excludeId?: string): SpaceSummary | undefined {
  return sortSpaces(spaces).find((space) => space.state === "active" && space.id !== excludeId);
}
