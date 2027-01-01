// 看板任务树的纯函数：按展开状态和筛选把树摊成要画的行，以及跳到一条任务时要改哪些状态。不碰 store，不依赖 React。
import type { BoardRollup, BoardTask, BoardTaskStatus, BoardTree } from "@actspace/shared";

/** 一条任务下面先挂这么多条子任务，滚到底再接着挂这么多。 */
export const BOARD_CHILD_PAGE = 50;
/** 第一层在 `limits` 里的键。 */
export const BOARD_ROOT = "";

export type BoardFilter = "unfinished" | "blocked" | "all";

export type BoardView = {
  /** 只看没做完的：做完、取消的任务和整组做完的分组不画。 */
  readonly unfinishedOnly: boolean;
  /** 只看卡住的：只画卡住的任务和下面有卡住任务的分组。开着时盖过 `unfinishedOnly`。 */
  readonly blockedOnly: boolean;
  /** 用户点过的分组：展开还是收起。没点过的按默认。 */
  readonly open: ReadonlyMap<string, boolean>;
  /** 上级 → 它下面挂到第几条。没有就是 `BOARD_CHILD_PAGE`。 */
  readonly limits: ReadonlyMap<string, number>;
};

export const INITIAL_BOARD_VIEW: BoardView = Object.freeze({
  unfinishedOnly: true,
  blockedOnly: false,
  open: new Map<string, boolean>(),
  limits: new Map<string, number>(),
});

export type BoardRow =
  /** 下面有要画的子任务：点它展开、收起。`rollup` 是进度，取消了的没有。 */
  | { readonly kind: "group"; readonly task: BoardTask; readonly depth: number; readonly status: BoardTaskStatus; readonly rollup: BoardRollup | undefined; readonly open: boolean }
  | { readonly kind: "task"; readonly task: BoardTask; readonly depth: number; readonly status: BoardTaskStatus }
  /** 这一层还有没挂上的：滚到这里接着挂。 */
  | { readonly kind: "more"; readonly parent: string; readonly depth: number; readonly limit: number };

/** 现在按哪种筛选画。看板上已经没有卡住的任务时，「只看卡住的」不算数。 */
export function boardFilterOf(view: BoardView, tree: BoardTree): BoardFilter {
  if (view.blockedOnly && tree.summary.blocked > 0) return "blocked";
  return view.unfinishedOnly ? "unfinished" : "all";
}

function shown(tree: BoardTree, task: BoardTask, filter: BoardFilter): boolean {
  if (filter === "all") return true;
  if (filter === "blocked") return (tree.rollupOf(task.id)?.blocked ?? (task.status === "blocked" ? 1 : 0)) > 0;
  const status = tree.statusOf(task.id);
  return status !== "done" && status !== "cancelled";
}

const childrenOf = (tree: BoardTree, parent: string): readonly BoardTask[] => (parent === BOARD_ROOT ? tree.roots : tree.childrenOf(parent));

/** 没点过的分组：第一层展开，再往下收起；做完、取消的收起。只看卡住的时候都展开，不然看不到卡在哪一条。 */
function openByDefault(depth: number, status: BoardTaskStatus, filter: BoardFilter): boolean {
  if (filter === "blocked") return true;
  return depth === 1 && status !== "done" && status !== "cancelled";
}

/**
 * 要画的行，从上到下。工作量和画出来的行数、展开的分组的子任务数成正比：收起的分组下面不往下走，
 * 一层超过 `limits` 的部分不画，只留一行「还有」。
 */
export function boardRows(tree: BoardTree, view: BoardView): BoardRow[] {
  const filter = boardFilterOf(view, tree);
  const rows: BoardRow[] = [];
  const walk = (parent: string, depth: number): void => {
    const limit = view.limits.get(parent) ?? BOARD_CHILD_PAGE;
    let count = 0;
    for (const task of childrenOf(tree, parent)) {
      if (!shown(tree, task, filter)) continue;
      count += 1;
      if (count > limit) {
        rows.push({ kind: "more", parent, depth, limit });
        return;
      }
      const status = tree.statusOf(task.id) ?? task.status;
      if (!tree.childrenOf(task.id).some((child) => shown(tree, child, filter))) {
        rows.push({ kind: "task", task, depth, status });
        continue;
      }
      const open = view.open.get(task.id) ?? openByDefault(depth, status, filter);
      rows.push({ kind: "group", task, depth, status, rollup: tree.rollupOf(task.id), open });
      if (open) walk(task.id, depth + 1);
    }
  };
  walk(BOARD_ROOT, 1);
  return rows;
}

export function toggleBoardGroup(view: BoardView, id: string, open: boolean): BoardView {
  return { ...view, open: new Map(view.open).set(id, open) };
}

/** 这一层再挂一页。 */
export function showMoreBoardRows(view: BoardView, parent: string): BoardView {
  return { ...view, limits: new Map(view.limits).set(parent, (view.limits.get(parent) ?? BOARD_CHILD_PAGE) + BOARD_CHILD_PAGE) };
}

/**
 * 跳到一条任务之前：展开它的各级上级，每一层挂到它所在的那一页；它或者某一级上级被现在的筛选挡住时，关掉筛选。
 * 不认识的编号原样返回。
 */
export function revealBoardTask(tree: BoardTree, view: BoardView, id: string): BoardView {
  const task = tree.byId.get(id);
  if (!task) return view;
  const chain = [...tree.pathOf(id), task];
  const visible = chain.every((node) => shown(tree, node, boardFilterOf(view, tree)));
  const next: BoardView = visible ? view : { ...view, unfinishedOnly: false, blockedOnly: false };
  const filter = boardFilterOf(next, tree);
  const open = new Map(next.open);
  const limits = new Map(next.limits);
  chain.forEach((node, index) => {
    const parent = index === 0 ? BOARD_ROOT : chain[index - 1]!.id;
    if (index > 0) open.set(parent, true);
    let position = 0;
    for (const sibling of childrenOf(tree, parent)) {
      if (!shown(tree, sibling, filter)) continue;
      position += 1;
      if (sibling.id === node.id) break;
    }
    const needed = Math.ceil(position / BOARD_CHILD_PAGE) * BOARD_CHILD_PAGE;
    if (needed > (limits.get(parent) ?? BOARD_CHILD_PAGE)) limits.set(parent, needed);
  });
  return { ...next, open, limits };
}
