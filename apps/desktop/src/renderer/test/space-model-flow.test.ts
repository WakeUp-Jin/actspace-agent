import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SpaceSummary } from "@actspace/shared";
import type { SpaceNav } from "../components/space/nav/space-nav-context";
import { afterSpaceArchived, leaveRemovedSpace } from "../components/space/model/space-flow";
import { createSpaceListStore, firstActiveSpace, applySpaceListChange, sortSpaces, spaceListStore } from "../components/space/model/space-list-store";
import { COORD_TAB } from "../components/space/model/space-selectors";
import { selectSpaceUi, viewActions, viewStore } from "../components/space/model/view-store";

const space = (id: string, createdAt: string, state: SpaceSummary["state"] = "active"): SpaceSummary =>
  ({ id, name: id, avatar: 0, state, memberCount: 0, awaitingDecision: 0, createdAt }) as SpaceSummary;

const nav = (): SpaceNav => ({ openSpace: vi.fn(), openRoster: vi.fn(), openNewSpace: vi.fn(), openChannelSettings: vi.fn(), openHostSettings: vi.fn() });

describe("sortSpaces / firstActiveSpace", () => {
  const list = [space("c", "2026-03-01"), space("a", "2026-01-01", "archived"), space("b", "2026-02-01")];

  it("按创建时间从旧到新，不改原数组", () => {
    expect(sortSpaces(list).map((s) => s.id)).toEqual(["a", "b", "c"]);
    expect(list.map((s) => s.id)).toEqual(["c", "a", "b"]);
  });

  it("第一个没归档的；可以排除一个；都归档了没有", () => {
    expect(firstActiveSpace(list)?.id).toBe("b");
    expect(firstActiveSpace(list, "b")?.id).toBe("c");
    expect(firstActiveSpace([space("x", "1", "archived")])).toBeUndefined();
    expect(firstActiveSpace([])).toBeUndefined();
  });
});

describe("applySpaceListChange", () => {
  const a = space("a", "1");
  it("added / updated 按 id 幂等；removed 不存在原样返回", () => {
    const list = [a];
    expect(applySpaceListChange(list, { type: "added", summary: space("b", "2") }).map((s) => s.id)).toEqual(["a", "b"]);
    const updated = applySpaceListChange(list, { type: "updated", summary: { ...a, name: "新名" } });
    expect(updated).toHaveLength(1);
    expect(updated[0]?.name).toBe("新名");
    expect(applySpaceListChange(list, { type: "added", summary: a })).toHaveLength(1);
    expect(applySpaceListChange(list, { type: "removed", id: "zzz" })).toBe(list);
    expect(applySpaceListChange(list, { type: "removed", id: "a" })).toEqual([]);
  });
});

describe("createSpaceListStore", () => {
  it("第一个订阅者开始监听；快照 → ready；变化合并；出错保留列表；最后一个退订后回到初始", () => {
    type Handlers = Parameters<NonNullable<Parameters<typeof createSpaceListStore>[0]>>[0];
    let handlers!: Handlers;
    const stop = vi.fn();
    const watch = vi.fn((h: Handlers) => { handlers = h; return stop; });
    const store = createSpaceListStore(watch);
    expect(watch).not.toHaveBeenCalled();
    const off = store.subscribe(() => undefined);
    expect(store.getState().status).toBe("loading");
    handlers.onSnapshot([space("a", "1")]);
    expect(store.getState()).toMatchObject({ status: "ready" });
    handlers.onChange({ type: "added", summary: space("b", "2") });
    expect(store.getState().spaces).toHaveLength(2);
    handlers.onError?.(new Error("断了"));
    expect(store.getState()).toMatchObject({ status: "error", message: "断了" });
    expect(store.getState().spaces).toHaveLength(2);
    handlers.onChange({ type: "removed", id: "b" });
    expect(store.getState().status).toBe("ready");
    store.retry();
    expect(stop).toHaveBeenCalledTimes(1);
    expect(watch).toHaveBeenCalledTimes(2);
    expect(store.getState().status).toBe("loading");
    off();
    expect(stop).toHaveBeenCalledTimes(2);
    expect(store.getState()).toEqual({ status: "loading", spaces: [] });
  });
});

describe("leaveRemovedSpace / afterSpaceArchived", () => {
  beforeEach(() => viewStore.reset());

  it("切到第一个没归档的 Space，并忘掉被删 Space 的界面状态", () => {
    const spaces = [space("c", "3"), space("rm", "1"), space("b", "2")];
    const spy = vi.spyOn(spaceListStore, "getState").mockReturnValue({ status: "ready", spaces });
    viewActions.openSpace("rm", "fe");
    const n = nav();
    leaveRemovedSpace(n, "rm");
    expect(n.openSpace).toHaveBeenCalledWith("b");
    expect(n.openRoster).not.toHaveBeenCalled();
    expect(viewStore.getState().spaces["rm"]).toBeUndefined();
    spy.mockRestore();
  });

  it("只剩已归档的或没有别的 Space：去名册", () => {
    const spy = vi.spyOn(spaceListStore, "getState").mockReturnValue({ status: "ready", spaces: [space("rm", "1"), space("old", "0", "archived")] });
    const n = nav();
    leaveRemovedSpace(n, "rm");
    expect(n.openRoster).toHaveBeenCalledTimes(1);
    expect(n.openSpace).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  it("afterSpaceArchived：关设置页、界面状态停在协调 Agent 标签、切到第一个没归档的 Space", () => {
    const spy = vi.spyOn(spaceListStore, "getState").mockReturnValue({ status: "ready", spaces: [space("s1", "1"), space("b", "2")] });
    viewActions.openTab("s1", "fe");
    viewActions.openSettings("danger");
    const n = nav();
    afterSpaceArchived(n, "s1");
    expect(viewStore.getState().screen).toBe("chat");
    expect(selectSpaceUi(viewStore.getState(), "s1").activeTab).toBe(COORD_TAB);
    expect(n.openSpace).toHaveBeenCalledWith("b");
    spy.mockRestore();
  });

  it("afterSpaceArchived：没有别的没归档的 Space 就去名册", () => {
    const spy = vi.spyOn(spaceListStore, "getState").mockReturnValue({ status: "ready", spaces: [space("s1", "1"), space("old", "0", "archived")] });
    const n = nav();
    afterSpaceArchived(n, "s1");
    expect(n.openRoster).toHaveBeenCalledTimes(1);
    expect(n.openSpace).not.toHaveBeenCalled();
    spy.mockRestore();
  });
});
