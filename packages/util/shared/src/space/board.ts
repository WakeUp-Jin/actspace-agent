import { SpaceServiceError, type Unsubscribe } from "./common";

/**
 * 共享看板（V1-05）：任务和通知。看板的任何变化都不叫醒人，需要谁做事就给他发消息。
 * 任务是一棵树：带 `parent` 的挂在别的任务下面。只有叶子的状态是写进去的，分组（下面有没取消的子任务）的状态和进度从子任务算。
 */

export type BoardTaskStatus = "planned" | "assigned" | "in-progress" | "done" | "blocked" | "cancelled";
export const BOARD_TASK_STATUSES: readonly BoardTaskStatus[] = Object.freeze(["planned", "assigned", "in-progress", "done", "blocked", "cancelled"]);
/** 成员名下「还没做完」的状态：结果通知里列出这些任务。待派的没有派给谁，不在里面。 */
export const BOARD_OPEN_TASK_STATUSES: readonly BoardTaskStatus[] = Object.freeze(["assigned", "in-progress", "blocked"]);
/** 必须有 `assignee` 的状态。 */
export const BOARD_ASSIGNED_TASK_STATUSES = BOARD_OPEN_TASK_STATUSES;
/** 没取消的状态：分组的计数按这几种分。 */
export type BoardLiveStatus = Exclude<BoardTaskStatus, "cancelled">;
export const BOARD_LIVE_TASK_STATUSES: readonly BoardLiveStatus[] = Object.freeze(["planned", "assigned", "in-progress", "blocked", "done"]);

/** 树最多几层（根是第 1 层）。 */
export const BOARD_MAX_DEPTH = 6;
/** 一次 `planTasks` 最多写几条。 */
export const BOARD_PLAN_MAX_TASKS = 200;
/** 一个 Space 里没做完的任务（待派、已派、进行中、卡住）最多几条。 */
export const BOARD_MAX_UNFINISHED_TASKS = 5_000;

/** 谁在写看板：协调 Agent，或某个 Worker Agent。用户只看，不写（K7）。 */
export type BoardActor = { readonly kind: "coordinator" } | { readonly kind: "worker"; readonly agentId: string };

export type BoardTask = {
  /** Space 内的短编号：T1、T2……方便在消息里提到。挪到别的上级下面不换编号。 */
  readonly id: string;
  readonly title: string;
  readonly detail: string;
  /** 上级任务的编号；没有就是根。 */
  readonly parent?: string;
  /** 派给哪个成员（agentId）。待派的任务没有；已派、进行中、卡住的一定有。 */
  readonly assignee?: string;
  /** 写进去的状态。分组显示的状态是从子任务算的，见 `buildBoardTree` 的 `statusOf`。 */
  readonly status: BoardTaskStatus;
  /** 最近一句进展或结果。 */
  readonly note?: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  /** 第一次标成完成的时间；回放看板记录时算出，老任务也有，从没完成过的没有。改回别的状态再做完不更新它。 */
  readonly doneAt?: string;
  /** 派给现在这个人的时间；回放时算出。新建时就派了人的没有这个字段，用 `createdAt`。 */
  readonly assignedAt?: string;
  /** 由哪一次 `planTasks` 写进来的（那一行记录的顺序号）；回放时算出。同一批的任务这个值相同。 */
  readonly planSeq?: number;
};

/** 一个分组下面没取消的叶子，按状态数。 */
export type BoardRollup = { readonly [K in BoardLiveStatus]: number } & { readonly total: number };
export const EMPTY_BOARD_ROLLUP: BoardRollup = Object.freeze({ planned: 0, assigned: 0, "in-progress": 0, blocked: 0, done: 0, total: 0 });

/** 分组的状态（K13）：全部做完是做完，有进行中是进行中，有卡住是卡住，有已派是已派，其余是待派。 */
export function rollupStatus(rollup: BoardRollup): BoardLiveStatus {
  if (rollup.total > 0 && rollup.done === rollup.total) return "done";
  if (rollup["in-progress"] > 0) return "in-progress";
  if (rollup.blocked > 0) return "blocked";
  if (rollup.assigned > 0) return "assigned";
  return "planned";
}

/** `T12` 的 12；不是任务编号时是 `NaN`。子任务按它排。 */
export const boardTaskNumber = (id: string): number => (/^T[1-9]\d*$/.test(id) ? Number(id.slice(1)) : Number.NaN);

export type BoardTaskRef = { readonly id: string; readonly title: string };

/**
 * 一份任务列表算出来的树。界面和统计用它；看板服务自己增量维护同样的数，用例拿这里的结果对。
 * 规则：取消了的任务连同它下面的，不计入上级；没取消、下面有没取消的子任务的是分组；其余是叶子。
 */
export type BoardTree = {
  readonly byId: ReadonlyMap<string, BoardTask>;
  /** 没有上级（或上级不在列表里）的任务，按编号排。 */
  readonly roots: readonly BoardTask[];
  /** 整块看板没取消的叶子，按状态数。 */
  readonly summary: BoardRollup;
  /** 直接子任务，按编号排；没有是空数组。 */
  childrenOf(id: string): readonly BoardTask[];
  isGroup(id: string): boolean;
  /** 分组才有。 */
  rollupOf(id: string): BoardRollup | undefined;
  /** 显示用的状态：分组是算出来的，别的是写进去的。不认识的编号是 `undefined`。 */
  statusOf(id: string): BoardTaskStatus | undefined;
  /** 各级上级，从根到直接上级，不含自己。 */
  pathOf(id: string): readonly BoardTask[];
  /** 派给这个成员的任务，按编号排。 */
  tasksOf(agentId: string): readonly BoardTask[];
  /** 要不要进统计：不是分组，也不是取消了的分组。 */
  counted(id: string): boolean;
};

const NO_TASKS: readonly BoardTask[] = Object.freeze([]);
type MutableRollup = { -readonly [K in keyof BoardRollup]: number };

/** 按编号排一次，再各过一遍；列表本来就按编号排，工作量和任务数成正比。 */
export function buildBoardTree(tasks: readonly BoardTask[]): BoardTree {
  const byId = new Map<string, BoardTask>();
  for (const task of tasks) byId.set(task.id, task);
  const children = new Map<string, BoardTask[]>();
  const byAssignee = new Map<string, BoardTask[]>();
  const roots: BoardTask[] = [];
  const ordered = [...byId.values()].sort((a, b) => boardTaskNumber(a.id) - boardTaskNumber(b.id));
  for (const task of ordered) {
    if (task.parent !== undefined && byId.has(task.parent)) {
      const list = children.get(task.parent);
      if (list) list.push(task);
      else children.set(task.parent, [task]);
    } else roots.push(task);
    if (task.assignee !== undefined) {
      const list = byAssignee.get(task.assignee);
      if (list) list.push(task);
      else byAssignee.set(task.assignee, [task]);
    }
  }
  const rollups = new Map<string, BoardRollup>();
  const add = (into: MutableRollup, from: BoardRollup): void => {
    for (const status of BOARD_LIVE_TASK_STATUSES) into[status] += from[status];
    into.total += from.total;
  };
  /**
   * 这条任务给上级贡献的计数；顺手记下分组自己的。取消了的任务贡献是零，但它下面的照样算，界面展开时要用。
   * 成环的任务从根走不到，不会进来；深度有上限，递归不会深。
   */
  const contribution = (task: BoardTask): BoardRollup => {
    const sum: MutableRollup = { ...EMPTY_BOARD_ROLLUP };
    let live = 0;
    for (const child of children.get(task.id) ?? NO_TASKS) {
      const part = contribution(child);
      if (child.status === "cancelled") continue;
      live += 1;
      add(sum, part);
    }
    if (task.status === "cancelled") return EMPTY_BOARD_ROLLUP;
    if (live === 0) return { ...EMPTY_BOARD_ROLLUP, [task.status]: 1, total: 1 };
    rollups.set(task.id, Object.freeze(sum));
    return sum;
  };
  const summary: MutableRollup = { ...EMPTY_BOARD_ROLLUP };
  for (const root of roots) add(summary, contribution(root));
  return {
    byId,
    roots,
    summary: Object.freeze(summary),
    childrenOf: (id) => children.get(id) ?? NO_TASKS,
    isGroup: (id) => rollups.has(id),
    rollupOf: (id) => rollups.get(id),
    statusOf: (id) => {
      const rollup = rollups.get(id);
      return rollup ? rollupStatus(rollup) : byId.get(id)?.status;
    },
    pathOf: (id) => {
      const path: BoardTask[] = [];
      const seen = new Set([id]);
      let parent = byId.get(id)?.parent;
      while (parent !== undefined && !seen.has(parent)) {
        const task = byId.get(parent);
        if (!task) break;
        path.unshift(task);
        seen.add(parent);
        parent = task.parent;
      }
      return path;
    },
    tasksOf: (agentId) => byAssignee.get(agentId) ?? NO_TASKS,
    counted: (id) => {
      const task = byId.get(id);
      if (!task || rollups.has(id)) return false;
      return task.status !== "cancelled" || !children.has(id);
    },
  };
}

/** 看板任务的汇总：按状态数，加「平均做完」用的时长。统计标签和测试共用。只数叶子，分组不算。 */
export type BoardTaskSummary = {
  readonly total: number;
  readonly byStatus: Readonly<Record<BoardTaskStatus, number>>;
  /** 已完成且有 `doneAt` 的任务，从派出（`assignedAt`，没有就用 `createdAt`）到第一次完成的平均毫秒；没有就缺省。 */
  readonly averageDoneMs?: number;
};

/** 汇总当前看板上的任务。工作量和任务数成正比。`tree` 已经有就传进来，不重算。 */
export function summarizeBoardTasks(tasks: readonly BoardTask[], tree: BoardTree = buildBoardTree(tasks)): BoardTaskSummary {
  const byStatus: Record<BoardTaskStatus, number> = { planned: 0, assigned: 0, "in-progress": 0, done: 0, blocked: 0, cancelled: 0 };
  let total = 0;
  let doneMs = 0;
  let doneCount = 0;
  for (const task of tasks) {
    if (!tree.counted(task.id)) continue;
    total += 1;
    byStatus[task.status] += 1;
    if (task.status !== "done" || !task.doneAt) continue;
    const span = Date.parse(task.doneAt) - Date.parse(task.assignedAt ?? task.createdAt);
    if (!Number.isFinite(span)) continue;
    doneMs += Math.max(0, span);
    doneCount += 1;
  }
  return { total, byStatus, ...(doneCount ? { averageDoneMs: Math.round(doneMs / doneCount) } : {}) };
}

export type BoardNotice = {
  /** N1、N2…… */
  readonly id: string;
  readonly text: string;
  readonly author: BoardActor;
  readonly createdAt: string;
  readonly withdrawnAt?: string;
};

/** 新建并派出一条任务；`parent` 给了就挂在那条下面。 */
export type BoardTaskInput = { readonly title: string; readonly detail: string; readonly assignee: string; readonly parent?: string };
/**
 * 协调 Agent 能改任何一条；Worker Agent 只能改派给自己的那条的 `status` 和 `note`。
 * `assignee`、`parent` 填 `null` 是清掉：没有 `assignee` 的回到待派，没有 `parent` 的变成根。
 */
export type BoardTaskPatch = {
  readonly title?: string;
  readonly detail?: string;
  readonly assignee?: string | null;
  readonly status?: BoardTaskStatus;
  readonly note?: string;
  readonly parent?: string | null;
};

/** `planTasks` 的一条：标题、具体要求，下面还可以再挂。 */
export type BoardPlanNode = { readonly title: string; readonly detail?: string; readonly children?: readonly BoardPlanNode[] };
export type BoardPlanInput = { readonly parent?: string; readonly tasks: readonly BoardPlanNode[] };
/** 写进去之后带编号的同一棵结构。 */
export type BoardPlannedNode = { readonly id: string; readonly title: string; readonly children?: readonly BoardPlannedNode[] };
export type BoardPlanResult = { readonly parent?: string; readonly count: number; readonly tasks: readonly BoardPlannedNode[] };

/** 给模型读的一条任务：带显示用的状态；分组带计数。 */
export type BoardTaskView = {
  readonly task: BoardTask;
  readonly status: BoardTaskStatus;
  /** 分组才有。 */
  readonly rollup?: BoardRollup;
  /** 直接子任务有几条（含取消的）。 */
  readonly children: number;
  /** 在这次结果里的层级，从 0 起；只有按层读的结果带。 */
  readonly depth?: number;
  /** 各级上级，从根到直接上级；只有查单条和按条件查的结果带。 */
  readonly path?: readonly BoardTaskRef[];
};
/**
 * 有界地读任务。三种：
 * - `children`：读 `under` 下面的子任务（不给就是根这一层），没做完的排前面；`depth` 往下几层，1–3，默认 1。
 * - `task`：读一条。
 * - `search`：在整棵树里查不是分组的任务，`status`、`assignee` 都给就两个都要满足。
 * `limit` 默认 50，最多 200；`cursor` 用上一页返回的 `nextCursor`。
 */
export type BoardQuery =
  | { readonly kind: "children"; readonly under?: string; readonly depth?: number; readonly limit?: number; readonly cursor?: string }
  | { readonly kind: "task"; readonly taskId: string }
  | { readonly kind: "search"; readonly status?: BoardTaskStatus; readonly assignee?: string; readonly limit?: number; readonly cursor?: string };
export type BoardQueryResult = {
  readonly version: number;
  /** 整块看板没取消的叶子，按状态数。 */
  readonly summary: BoardRollup;
  readonly tasks: readonly BoardTaskView[];
  readonly nextCursor?: string;
};
export const BOARD_QUERY_DEFAULT_LIMIT = 50;
export const BOARD_QUERY_MAX_LIMIT = 200;
export const BOARD_QUERY_MAX_DEPTH = 3;

/** 一条有子任务的任务现在的进度：下面做完几条、一共几条（不数取消的）、还有几条没派人。 */
export type BoardGroupRef = BoardTaskRef & { readonly done: number; readonly total: number; readonly planned: number };
/**
 * 一个成员手上的活，结果通知里用：名下还没做完的任务（`tasks`）、他最近一次做完的任务（`lastDone`，
 * 那条任务后来被重新打开、取消或换人就没有），和这些任务的直接上级现在的进度（`groups`，去重，按任务顺序）。
 */
export type BoardOpenWork = {
  readonly tasks: readonly BoardTask[];
  readonly groups: readonly BoardGroupRef[];
  readonly lastDone?: BoardTask;
};

/**
 * 一次变化的本体：加任务、改任务、一批计划、取消一个分组、发通知、撤回通知。也是推给界面的内容。
 * `tasks-cancelled`：`taskIds` 里的任务（含 `taskId` 自己）都变成取消，`updatedAt` 是这次变化的时间；`note` 只写在 `taskId` 上。
 */
export type BoardChangeBody =
  | { readonly type: "task-added"; readonly task: BoardTask }
  | { readonly type: "task-updated"; readonly taskId: string; readonly patch: BoardTaskPatch; readonly task: BoardTask }
  | { readonly type: "tasks-planned"; readonly parent?: string; readonly tasks: readonly BoardTask[] }
  | { readonly type: "tasks-cancelled"; readonly taskId: string; readonly taskIds: readonly string[]; readonly note?: string }
  | { readonly type: "notice-added"; readonly notice: BoardNotice }
  | { readonly type: "notice-withdrawn"; readonly noticeId: string; readonly notice: BoardNotice };

/** 一次变化：带顺序号（`board.jsonl` 里那一行的）、时间、谁做的。也是推给界面的 `board-changed` 事件的内容。 */
export type BoardChange = BoardChangeBody & { readonly seq: number; readonly at: string; readonly by: BoardActor };

export type BoardSnapshot = {
  readonly spaceId: string;
  /** 最后一次变化的顺序号；没有变化是 0。 */
  readonly version: number;
  readonly tasks: readonly BoardTask[];
  /** 全部通知，含已撤回的（带 `withdrawnAt`）。 */
  readonly notices: readonly BoardNotice[];
};

/** 当前有效的通知（没撤回的，最新的 20 条）。Space 里每条会话每次请求前比较 `version`，变了才把 `text` 追加进对话（V1-05 第 5 节）。 */
export type BoardNoticeDigest = {
  readonly version: number;
  readonly notices: readonly BoardNotice[];
  /** 给模型看的文字；没有有效通知时是空串。 */
  readonly text: string;
};
export const BOARD_DIGEST_MAX_NOTICES = 20;

export type BoardPermissionAction = "add-task" | "plan-tasks" | "assign-task" | "update-task" | "post-notice" | "withdraw-notice";

/** 权限检查失败：不满足时返回一句写明原因的错误，不是靠不给工具。 */
export class BoardPermissionError extends SpaceServiceError {
  readonly action: BoardPermissionAction;
  constructor(action: BoardPermissionAction, message: string) {
    super("BOARD_PERMISSION_DENIED", message);
    this.name = "BoardPermissionError";
    this.action = action;
  }
}

/**
 * 看板服务（全局，`space.board`，实现在 `@actspace/space-board`）。写入由服务按 `actor` 检查权限：
 * 读：都能；加任务、写一批计划、派活：只有协调 Agent；改任务：协调 Agent 任何一条，Worker Agent 只能改派给自己的；
 * 发通知：协调 Agent 和 Worker Agent；撤回通知：协调 Agent 任何一条，Worker Agent 自己发的。
 */
export interface SpaceBoardService {
  /** 整块看板。界面和统计用；给模型读用 `query`。 */
  read(spaceId: string): Promise<BoardSnapshot>;
  /** 有界地读任务。`children` 和 `task` 只碰要返回的那几条和它们的同级，`search` 把全部任务过一遍。 */
  query(spaceId: string, query: BoardQuery): Promise<BoardQueryResult>;
  /** 全部通知，含撤回了的，按发布顺序。只读内存，不带任务。 */
  notices(spaceId: string): Promise<readonly BoardNotice[]>;
  addTask(spaceId: string, actor: BoardActor, input: BoardTaskInput): Promise<BoardTask>;
  /** 一次写一批待派的任务，整批要么全写进去要么一条都不写。不给任何人发消息。 */
  planTasks(spaceId: string, actor: BoardActor, input: BoardPlanInput): Promise<BoardPlanResult>;
  /** 把一条已经在看板上的叶子派给 `assignee`（待派的派出去，已经派了的改派）。`previous` 是改之前的样子，消息没送到时用它改回去。 */
  assignTask(spaceId: string, actor: BoardActor, taskId: string, assignee: string): Promise<{ readonly task: BoardTask; readonly previous: BoardTask }>;
  /** 改一条任务。取消一个分组时，下面没做完的一起取消。 */
  updateTask(spaceId: string, actor: BoardActor, taskId: string, patch: BoardTaskPatch): Promise<BoardTask>;
  postNotice(spaceId: string, actor: BoardActor, text: string): Promise<BoardNotice>;
  withdrawNotice(spaceId: string, actor: BoardActor, noticeId: string): Promise<BoardNotice>;
  /** 某个成员名下还没做完的任务（结果通知里带上）。查按成员建的索引，工作量和看板上的任务总数无关。 */
  openWorkOf(spaceId: string, agentId: string): Promise<BoardOpenWork>;
  /** 当前有效通知的文字和版本号。只读内存里的状态，不读文件：每次请求都会调用，工作量和会话长短无关。 */
  noticeDigest(spaceId: string): BoardNoticeDigest;
  /** 看板有变化时回调（界面的 `board-changed`）。 */
  observe(spaceId: string, listener: (change: BoardChange) => void): Unsubscribe;
  /** Space 删除时清掉它的看板（释放内存和文件句柄；文件由 Space 服务删）。 */
  forget(spaceId: string): Promise<void>;
}
