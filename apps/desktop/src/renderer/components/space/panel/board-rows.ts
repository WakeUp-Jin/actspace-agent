// 看板任务树的纯函数：按展开状态和筛选把树摊成要画的行，以及跳到一条任务时要改哪些状态。不碰 store，不依赖 React。
import type { BoardLiveStatus, BoardRollup, BoardTask, BoardTaskStatus, BoardTree } from "@actspace/shared";

/** 一条任务下面先挂这么多条子任务，滚到底再接着挂这么多。 */
export const BOARD_CHILD_PAGE = 50;
/** 第一层在 `limits` 里的键。 */
export const BOARD_ROOT = "";
/** 只看一种状态时，这种状态的任务不超过这么多条就把分组全部展开；更多就只展开第一层，免得一次画出几千行。 */
export const BOARD_EXPAND_ALL_MAX = 100;

/** 分布条和图例里各种状态的顺序：做完的在最左，还没派的在最右。 */
export const BOARD_STATUS_ORDER: readonly BoardLiveStatus[] = Object.freeze(["done", "in-progress", "blocked", "assigned", "planned"]);

/** 没做完的、全部，或者只看某一种状态。 */
export type BoardFilter = "unfinished" | "all" | BoardLiveStatus;

export type BoardView = {
  /** 只看没做完的：做完、取消的任务和整组做完的分组不画。 */
  readonly unfinishedOnly: boolean;
  /** 只看这一种状态的任务和下面有这种任务的分组：点图例选的。选了就盖过 `unfinishedOnly`。 */
  readonly status: BoardLiveStatus | null;
  /** 用户点过的分组：展开还是收起。没点过的按默认。键是任务编号，按成员看时是 `boardMemberKey`。 */
  readonly open: ReadonlyMap<string, boolean>;
  /** 上级 → 它下面挂到第几条。没有就是 `BOARD_CHILD_PAGE`。 */
  readonly limits: ReadonlyMap<string, number>;
};

export const INITIAL_BOARD_VIEW: BoardView = Object.freeze({
  unfinishedOnly: true,
  status: null,
  open: new Map<string, boolean>(),
  limits: new Map<string, number>(),
});

export type BoardRow =
  /** 下面有要画的子任务：点它展开、收起。`rollup` 是进度，取消了的没有。第一层的画成小节标题。 */
  | { readonly kind: "group"; readonly task: BoardTask; readonly depth: number; readonly status: BoardTaskStatus; readonly rollup: BoardRollup | undefined; readonly open: boolean }
  | { readonly kind: "task"; readonly task: BoardTask; readonly depth: number; readonly status: BoardTaskStatus }
  /** 这一层还有没挂上的：滚到这里接着挂。 */
  | { readonly kind: "more"; readonly parent: string; readonly depth: number; readonly limit: number };

/** 现在按哪种筛选画。选中的那种状态在看板上已经一条都没有时，这个选择不算数。 */
export function boardFilterOf(view: BoardView, tree: BoardTree): BoardFilter {
  if (view.status !== null && tree.summary[view.status] > 0) return view.status;
  return view.unfinishedOnly ? "unfinished" : "all";
}

/** 一条不是分组的任务在这种筛选下画不画。 */
export function boardLeafShown(status: BoardTaskStatus, filter: BoardFilter): boolean {
  if (filter === "all") return true;
  if (filter === "unfinished") return status !== "done" && status !== "cancelled";
  return status === filter;
}

function shown(tree: BoardTree, task: BoardTask, filter: BoardFilter): boolean {
  if (filter === "all" || filter === "unfinished") return boardLeafShown(tree.statusOf(task.id) ?? task.status, filter);
  const rollup = tree.rollupOf(task.id);
  return rollup ? rollup[filter] > 0 : task.status === filter;
}

/** 只看一种状态、而且这种任务不多：分组全部展开，不然看不到是哪几条。 */
export function boardExpandsAll(tree: BoardTree, filter: BoardFilter): boolean {
  return filter !== "all" && filter !== "unfinished" && tree.summary[filter] <= BOARD_EXPAND_ALL_MAX;
}

const childrenOf = (tree: BoardTree, parent: string): readonly BoardTask[] => (parent === BOARD_ROOT ? tree.roots : tree.childrenOf(parent));

/** 没点过的分组：第一层展开，再往下收起；做完、取消的收起。只看一种状态时第一层都展开。 */
function openByDefault(depth: number, status: BoardTaskStatus, filter: BoardFilter, expandAll: boolean): boolean {
  if (expandAll) return true;
  if (depth !== 1) return false;
  return filter !== "all" && filter !== "unfinished" ? true : status !== "done" && status !== "cancelled";
}

/**
 * 要画的行，从上到下。工作量和画出来的行数、展开的分组的子任务数成正比：收起的分组下面不往下走，
 * 一层超过 `limits` 的部分不画，只留一行「还有」。
 */
export function boardRows(tree: BoardTree, view: BoardView): BoardRow[] {
  const filter = boardFilterOf(view, tree);
  const expandAll = boardExpandsAll(tree, filter);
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
      const open = view.open.get(task.id) ?? openByDefault(depth, status, filter, expandAll);
      rows.push({ kind: "group", task, depth, status, rollup: tree.rollupOf(task.id), open });
      if (open) walk(task.id, depth + 1);
    }
  };
  walk(BOARD_ROOT, 1);
  return rows;
}

/** 一个第一层的分组和它下面画出来的行；`head` 是空的那一段是直接挂在第一层的任务。小节标题滚动时只在自己这一段里吸顶。 */
export type BoardSection = { readonly key: string; readonly head: Extract<BoardRow, { kind: "group" }> | null; readonly rows: readonly BoardRow[] };

/** 把 `boardRows` 的结果按第一层切成段。 */
export function boardSections(rows: readonly BoardRow[]): BoardSection[] {
  const sections: Array<{ key: string; head: BoardSection["head"]; rows: BoardRow[] }> = [];
  for (const row of rows) {
    if (row.kind === "group" && row.depth === 1) {
      sections.push({ key: row.task.id, head: row, rows: [] });
      continue;
    }
    let current = sections[sections.length - 1];
    if (!current || (row.depth === 1 && current.head)) {
      current = { key: row.kind === "more" ? `more:${row.parent}` : `loose:${row.task.id}`, head: null, rows: [] };
      sections.push(current);
    }
    current.rows.push(row);
  }
  return sections;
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
  const next: BoardView = visible ? view : { ...view, unfinishedOnly: false, status: null };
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
