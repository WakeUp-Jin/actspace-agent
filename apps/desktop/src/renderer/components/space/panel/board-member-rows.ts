// 看板「按成员看」的纯函数：同一棵任务树，按负责人分组摊成要画的行。不碰 store，不依赖 React。
import { EMPTY_BOARD_ROLLUP, boardTaskNumber, type BoardRollup, type BoardTask, type BoardTaskStatus, type BoardTree } from "@actspace/shared";
import { BOARD_CHILD_PAGE, boardExpandsAll, boardFilterOf, boardLeafShown, type BoardView } from "./board-rows";

/** 「待派」这一组在 `open`、`limits` 里的键。任务编号是 `T` 开头，成员的键带 `@`，不会撞。 */
export const BOARD_POOL = "@pool";
/** 成员这一层在 `limits` 里的键：成员很多时也是先挂一页。 */
export const BOARD_MEMBERS = "@members";
export const boardMemberKey = (agentId: string): string => `@member:${agentId}`;
/** 有任务的成员不超过这么多个时，各组默认展开。 */
export const BOARD_MEMBERS_OPEN_MAX = 6;

export type BoardMemberRow =
  /** 一个成员，或者「待派」（`agentId` 是 null）。`rollup` 是他名下没取消的任务按状态数；`count` 是现在筛选下要画几条。 */
  | { readonly kind: "member"; readonly key: string; readonly agentId: string | null; readonly rollup: BoardRollup; readonly count: number; readonly open: boolean }
  /** `path` 是各级上级的标题：「登录改造 › 后端」，在第一层的是空串。 */
  | { readonly kind: "task"; readonly task: BoardTask; readonly status: BoardTaskStatus; readonly path: string }
  | { readonly kind: "more"; readonly parent: string; readonly limit: number }
  /** 手上没有没做完的任务、上面也没单独成组的成员；只看一种状态时不画。 */
  | { readonly kind: "idle"; readonly agentIds: readonly string[] };

type MemberWork = { readonly agentId: string; readonly tasks: BoardTask[]; readonly rollup: { -readonly [K in keyof BoardRollup]: number } };
type MemberIndex = { readonly pool: readonly BoardTask[]; readonly members: ReadonlyMap<string, MemberWork> };

const indexes = new WeakMap<BoardTree, MemberIndex>();

/**
 * 每个负责人名下的任务和待派的任务。只收不是分组的任务；上级取消了的不收，和顶上的总数对得上。
 * 一棵树只算一次，工作量和任务数成正比（层数有上限）。
 */
function memberIndexOf(tree: BoardTree): MemberIndex {
  const cached = indexes.get(tree);
  if (cached) return cached;
  const pool: BoardTask[] = [];
  const members = new Map<string, MemberWork>();
  const ordered = [...tree.byId.values()].sort((a, b) => boardTaskNumber(a.id) - boardTaskNumber(b.id));
  for (const task of ordered) {
    if (!tree.counted(task.id) || tree.pathOf(task.id).some((parent) => parent.status === "cancelled")) continue;
    if (task.status === "planned") {
      pool.push(task);
      continue;
    }
    if (task.assignee === undefined) continue;
    let work = members.get(task.assignee);
    if (!work) {
      work = { agentId: task.assignee, tasks: [], rollup: { ...EMPTY_BOARD_ROLLUP } };
      members.set(task.assignee, work);
    }
    work.tasks.push(task);
    if (task.status === "cancelled") continue;
    work.rollup[task.status] += 1;
    work.rollup.total += 1;
  }
  const index = { pool, members };
  indexes.set(tree, index);
  return index;
}

const openWork = (rollup: BoardRollup): number => rollup.assigned + rollup["in-progress"] + rollup.blocked;

/**
 * 按成员看的行：最上面是「待派」，然后是有任务要画的成员（卡住多的、在做多的排前面），最后一行是手上没活的成员。
 * `memberIds` 是 Space 现在的成员，按名册顺序；任务派给了已经不在 Space 里的 Agent 时，那个 Agent 也单独成一组。
 */
export function boardMemberRows(tree: BoardTree, view: BoardView, memberIds: readonly string[]): BoardMemberRow[] {
  const filter = boardFilterOf(view, tree);
  const expandAll = boardExpandsAll(tree, filter);
  const index = memberIndexOf(tree);
  const rows: BoardMemberRow[] = [];
  const pathOf = (task: BoardTask): string => tree.pathOf(task.id).map((item) => item.title).join(" › ");

  const order = new Map(memberIds.map((id, position) => [id, position]));
  const groups: Array<{ work: MemberWork; visible: BoardTask[] }> = [];
  for (const work of index.members.values()) {
    const visible = work.tasks.filter((task) => boardLeafShown(task.status, filter));
    if (visible.length > 0) groups.push({ work, visible });
  }
  groups.sort((a, b) => b.work.rollup.blocked - a.work.rollup.blocked
    || b.work.rollup["in-progress"] - a.work.rollup["in-progress"]
    || b.visible.length - a.visible.length
    || (order.get(a.work.agentId) ?? memberIds.length) - (order.get(b.work.agentId) ?? memberIds.length));
  const openGroups = expandAll || groups.length <= BOARD_MEMBERS_OPEN_MAX;

  const push = (key: string, agentId: string | null, rollup: BoardRollup, tasks: readonly BoardTask[], openDefault: boolean): void => {
    const open = view.open.get(key) ?? openDefault;
    rows.push({ kind: "member", key, agentId, rollup, count: tasks.length, open });
    if (!open) return;
    const limit = view.limits.get(key) ?? BOARD_CHILD_PAGE;
    for (const task of tasks.slice(0, limit)) rows.push({ kind: "task", task, status: task.status, path: pathOf(task) });
    if (tasks.length > limit) rows.push({ kind: "more", parent: key, limit });
  };

  const pool = boardLeafShown("planned", filter) ? index.pool : [];
  if (pool.length > 0) push(BOARD_POOL, null, { ...EMPTY_BOARD_ROLLUP, planned: pool.length, total: pool.length }, pool, expandAll);

  const limit = view.limits.get(BOARD_MEMBERS) ?? BOARD_CHILD_PAGE;
  for (const { work, visible } of groups.slice(0, limit)) push(boardMemberKey(work.agentId), work.agentId, work.rollup, visible, openGroups);
  if (groups.length > limit) rows.push({ kind: "more", parent: BOARD_MEMBERS, limit });

  if (filter === "all" || filter === "unfinished") {
    const listed = new Set(groups.map((group) => group.work.agentId));
    const idle = memberIds.filter((id) => !listed.has(id) && openWork(index.members.get(id)?.rollup ?? EMPTY_BOARD_ROLLUP) === 0);
    if (idle.length > 0) rows.push({ kind: "idle", agentIds: idle });
  }
  return rows;
}
