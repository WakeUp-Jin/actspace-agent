import { SpaceServiceError, type Unsubscribe } from "./common";

/** 共享看板（V1-05）：任务和通知。看板的任何变化都不叫醒人，需要谁做事就给他发消息。 */

export type BoardTaskStatus = "assigned" | "in-progress" | "done" | "blocked" | "cancelled";
export const BOARD_TASK_STATUSES: readonly BoardTaskStatus[] = Object.freeze(["assigned", "in-progress", "done", "blocked", "cancelled"]);
/** 「还没做完」的状态：结果通知里列出成员名下这些任务。 */
export const BOARD_OPEN_TASK_STATUSES: readonly BoardTaskStatus[] = Object.freeze(["assigned", "in-progress", "blocked"]);

/** 谁在写看板：协调 Agent，或某个 Worker Agent。用户只看，不写（K7）。 */
export type BoardActor = { readonly kind: "coordinator" } | { readonly kind: "worker"; readonly agentId: string };

export type BoardTask = {
  /** Space 内的短编号：T1、T2……方便在消息里提到。 */
  readonly id: string;
  readonly title: string;
  readonly detail: string;
  /** 派给哪个成员（agentId）。一定有，不存在没人领的任务（K2）。 */
  readonly assignee: string;
  readonly status: BoardTaskStatus;
  /** 最近一句进展或结果。 */
  readonly note?: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  /** 第一次标成完成的时间；回放看板记录时算出，老任务也有，从没完成过的没有。改回别的状态再做完不更新它。 */
  readonly doneAt?: string;
};

/** 看板任务的汇总：按状态数，加「平均做完」用的时长。统计标签和测试共用。 */
export type BoardTaskSummary = {
  readonly total: number;
  readonly byStatus: Readonly<Record<BoardTaskStatus, number>>;
  /** 已完成且有 `doneAt` 的任务，从派出（`createdAt`）到第一次完成的平均毫秒；没有就缺省。 */
  readonly averageDoneMs?: number;
};

/** 汇总当前看板上的任务。只做一次遍历，和任务数成正比。 */
export function summarizeBoardTasks(tasks: readonly BoardTask[]): BoardTaskSummary {
  const byStatus: Record<BoardTaskStatus, number> = { assigned: 0, "in-progress": 0, done: 0, blocked: 0, cancelled: 0 };
  let doneMs = 0;
  let doneCount = 0;
  for (const task of tasks) {
    byStatus[task.status] += 1;
    if (task.status !== "done" || !task.doneAt) continue;
    const span = Date.parse(task.doneAt) - Date.parse(task.createdAt);
    if (!Number.isFinite(span)) continue;
    doneMs += Math.max(0, span);
    doneCount += 1;
  }
  return { total: tasks.length, byStatus, ...(doneCount ? { averageDoneMs: Math.round(doneMs / doneCount) } : {}) };
}

export type BoardNotice = {
  /** N1、N2…… */
  readonly id: string;
  readonly text: string;
  readonly author: BoardActor;
  readonly createdAt: string;
  readonly withdrawnAt?: string;
};

export type BoardTaskInput = { readonly title: string; readonly detail: string; readonly assignee: string };
/** 协调 Agent 能改任何一条（含改派、取消）；Worker Agent 只能改派给自己的那条的 `status` 和 `note`。 */
export type BoardTaskPatch = {
  readonly title?: string;
  readonly detail?: string;
  readonly assignee?: string;
  readonly status?: BoardTaskStatus;
  readonly note?: string;
};

/** `board.jsonl` 里一行记录的变化本体：加任务、改任务、发通知、撤回通知。 */
export type BoardChangeBody =
  | { readonly type: "task-added"; readonly task: BoardTask }
  | { readonly type: "task-updated"; readonly taskId: string; readonly patch: BoardTaskPatch; readonly task: BoardTask }
  | { readonly type: "notice-added"; readonly notice: BoardNotice }
  | { readonly type: "notice-withdrawn"; readonly noticeId: string; readonly notice: BoardNotice };

/** 一次变化：带顺序号（写进文件的那个）、时间、谁做的。也是推给界面的 `board-changed` 事件的内容。 */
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

export type BoardPermissionAction = "add-task" | "update-task" | "post-notice" | "withdraw-notice";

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
 * 读：都能；加任务：只有协调 Agent；改任务：协调 Agent 任何一条，Worker Agent 只能改派给自己的；
 * 发通知：协调 Agent 和 Worker Agent；撤回通知：协调 Agent 任何一条，Worker Agent 自己发的。
 */
export interface SpaceBoardService {
  read(spaceId: string): Promise<BoardSnapshot>;
  addTask(spaceId: string, actor: BoardActor, input: BoardTaskInput): Promise<BoardTask>;
  updateTask(spaceId: string, actor: BoardActor, taskId: string, patch: BoardTaskPatch): Promise<BoardTask>;
  postNotice(spaceId: string, actor: BoardActor, text: string): Promise<BoardNotice>;
  withdrawNotice(spaceId: string, actor: BoardActor, noticeId: string): Promise<BoardNotice>;
  /** 某个成员名下还没做完的任务（结果通知里带上）。 */
  openTasksOf(spaceId: string, agentId: string): Promise<readonly BoardTask[]>;
  /** 当前有效通知的文字和版本号。只读内存里的状态，不读文件：每次请求都会调用，工作量和会话长短无关。 */
  noticeDigest(spaceId: string): BoardNoticeDigest;
  /** 看板有变化时回调（界面的 `board-changed`）。 */
  observe(spaceId: string, listener: (change: BoardChange) => void): Unsubscribe;
  /** Space 删除时清掉它的看板（释放内存和文件句柄；文件由 Space 服务删）。 */
  forget(spaceId: string): Promise<void>;
}
