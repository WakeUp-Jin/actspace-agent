import { AppendOnlyJsonl } from "@actspace/append-store";
import {
  BOARD_ASSIGNED_TASK_STATUSES,
  BOARD_DIGEST_MAX_NOTICES,
  BOARD_MAX_DEPTH,
  BOARD_MAX_UNFINISHED_TASKS,
  BOARD_PLAN_MAX_TASKS,
  BOARD_QUERY_DEFAULT_LIMIT,
  BOARD_QUERY_MAX_DEPTH,
  BOARD_QUERY_MAX_LIMIT,
  BOARD_TASK_STATUSES,
  BoardPermissionError,
  SpaceServiceError,
  homePath,
  notImplementedService,
  type BoardActor,
  type BoardChange,
  type BoardChangeBody,
  type BoardGroupRef,
  type BoardNotice,
  type BoardNoticeDigest,
  type BoardOpenWork,
  type BoardPlanInput,
  type BoardPlanNode,
  type BoardPlanResult,
  type BoardPermissionAction,
  type BoardPlannedNode,
  type BoardQuery,
  type BoardQueryResult,
  type BoardSnapshot,
  type BoardTask,
  type BoardTaskInput,
  type BoardTaskPatch,
  type BoardTaskRef,
  type BoardTaskStatus,
  type BoardTaskView,
  type ContextTextGetter,
  type ContextTextVariables,
  type SpaceBoardService,
  type Unsubscribe,
} from "@actspace/shared";
import { boardText, noticeLine, type BoardTextName } from "./texts.js";
import { TaskIndex } from "./tree.js";

/** 骨架：看板服务能装载，方法先抛「还没实现」。其他包的单元测试想要一个不落盘的占位时用它。 */
export function createBoardSkeleton(): SpaceBoardService {
  return notImplementedService<SpaceBoardService>(
    "space-board",
    {
      read: "async",
      query: "async",
      notices: "async",
      addTask: "async",
      planTasks: "async",
      assignTask: "async",
      updateTask: "async",
      postNotice: "async",
      withdrawNotice: "async",
      openWorkOf: "async",
      noticeDigest: "sync",
      observe: "sync",
      forget: "async",
    },
    { observe: () => () => undefined },
  );
}

/**
 * `board.jsonl` 里一行的内容：变化本体加时间和操作人；顺序号和校验和由追加存储写。
 * 和推给界面的 `BoardChange` 只差一处：`task-updated` 新写的行只记变化的字段（`patch`），不带整条任务，
 * 回放时按 `patch` 改出来。旧行带着整条任务，照旧用它。
 */
type BoardRecordBody =
  | Exclude<BoardChangeBody, { readonly type: "task-updated" }>
  | { readonly type: "task-updated"; readonly taskId: string; readonly patch: BoardTaskPatch; readonly task?: BoardTask };
export type BoardRecord = BoardRecordBody & { readonly at: string; readonly by: BoardActor };

export const BOARD_TITLE_MAX_CHARS = 200;
export const BOARD_DETAIL_MAX_CHARS = 20_000;
export const BOARD_NOTE_MAX_CHARS = 2_000;
export const BOARD_NOTICE_MAX_CHARS = 2_000;
/** 一次 `planTasks` 里标题和具体要求加起来最多多少字符：一批写成 `board.jsonl` 的一行，不让一行无限长。 */
export const BOARD_PLAN_MAX_CHARS = 200_000;

export type BoardOptions = {
  /** 主目录；看板文件在 `<dataRoot>/spaces/<spaceId>/board.jsonl`。 */
  readonly dataRoot: string;
  readonly now?: () => Date;
  /** 监听器抛错时报告；不影响写入。 */
  readonly onError?: (error: unknown) => void;
  /** 渲染给模型看的错误文字；没有就用 `texts.ts` 里的默认文字。 */
  readonly getText?: ContextTextGetter;
};

const EMPTY_DIGEST: BoardNoticeDigest = Object.freeze({
  version: 0,
  notices: Object.freeze([]) as readonly BoardNotice[],
  text: "",
});

const FINISHED: ReadonlySet<BoardTaskStatus> = new Set(["done", "cancelled"]);
const ASSIGNED: ReadonlySet<BoardTaskStatus> = new Set(BOARD_ASSIGNED_TASK_STATUSES);
const PATCH_KEYS = ["title", "detail", "assignee", "status", "note", "parent"] as const;

/** 一个 Space 的看板：状态在内存里折叠，写入排队，只有追加成功后才改内存。 */
class SpaceBoard {
  readonly index = new TaskIndex();
  readonly notices = new Map<string, BoardNotice>();
  readonly noticeOrder: BoardNotice[] = [];
  version = 0;
  /** 最后一次影响通知的变化的顺序号：任务变化不改它，Space 里的会话据此决定要不要重放通知。 */
  noticeVersion = 0;
  nextTask = 1;
  nextNotice = 1;
  digest: BoardNoticeDigest = EMPTY_DIGEST;
  snapshot: BoardSnapshot | undefined;
  noticeList: readonly BoardNotice[] | undefined;
  queue: Promise<unknown> = Promise.resolve();
  readonly log: AppendOnlyJsonl<BoardRecord>;
  constructor(
    readonly spaceId: string,
    dataRoot: string,
  ) {
    this.log = new AppendOnlyJsonl<BoardRecord>({
      root: homePath(dataRoot, "spaces", spaceId),
      fileName: "board.jsonl",
      validate: (record) => this.#validate(record),
    });
  }
  get tasks(): ReadonlyMap<string, BoardTask> {
    return this.index.tasks;
  }
  /** 只查会让折叠出错的东西（编号接不上、指向不存在的任务）；业务规则在写入前由服务检查。 */
  #validate(record: BoardRecord): void {
    const bad = (why: string): never => {
      throw new Error(`Invalid board record: ${why}`);
    };
    if (typeof record.at !== "string" || !Number.isFinite(Date.parse(record.at))) bad("at");
    if (!validActor(record.by)) bad("by");
    switch (record.type) {
      case "task-added":
        if (record.task.id !== `T${this.nextTask}`) bad(`task id ${record.task.id}, expected T${this.nextTask}`);
        if (record.task.parent !== undefined && !this.tasks.has(record.task.parent)) bad(`unknown parent ${record.task.parent}`);
        return;
      case "task-updated":
        if (!this.tasks.has(record.taskId) || (record.task !== undefined && record.task.id !== record.taskId))
          bad(`unknown task ${record.taskId}`);
        if (!record.patch || typeof record.patch !== "object") bad("patch");
        if (typeof record.patch.parent === "string" && !this.tasks.has(record.patch.parent))
          bad(`unknown parent ${record.patch.parent}`);
        return;
      case "tasks-planned": {
        if (!Array.isArray(record.tasks) || record.tasks.length === 0) bad("tasks");
        const batch = new Set<string>();
        record.tasks.forEach((task, offset) => {
          if (task.id !== `T${this.nextTask + offset}`) bad(`task id ${task.id}, expected T${this.nextTask + offset}`);
          if (task.parent !== undefined && !batch.has(task.parent) && !this.tasks.has(task.parent))
            bad(`unknown parent ${task.parent}`);
          batch.add(task.id);
        });
        return;
      }
      case "tasks-cancelled":
        if (!Array.isArray(record.taskIds) || !record.taskIds.includes(record.taskId)) bad("taskIds");
        for (const id of record.taskIds) if (!this.tasks.has(id)) bad(`unknown task ${id}`);
        return;
      case "notice-added":
        if (record.notice.id !== `N${this.nextNotice}`)
          bad(`notice id ${record.notice.id}, expected N${this.nextNotice}`);
        return;
      case "notice-withdrawn":
        if (!this.notices.has(record.noticeId) || this.notices.get(record.noticeId)!.withdrawnAt)
          bad(`notice ${record.noticeId}`);
        return;
      default:
        bad("type");
    }
  }
  /**
   * 放进索引前补上回放时算的字段（都不写进 `board.jsonl`）：
   * - `doneAt`：第一次看到状态是 done 的那条记录的时间，所以老任务也有；已经有就不动（做完又改回去、再做完，不更新）。
   * - `assignedAt`：建好之后负责人变了（先计划后派人、改派），是那条记录的时间；收回时去掉。
   * - `planSeq`：跟着任务不变。
   */
  #store(task: BoardTask, at: string): BoardTask {
    const prev = this.tasks.get(task.id);
    const doneAt = prev?.doneAt ?? (task.status === "done" ? at : undefined);
    const assignedAt =
      !prev || task.assignee === undefined ? undefined : task.assignee === prev.assignee ? prev.assignedAt : at;
    const planSeq = prev?.planSeq ?? task.planSeq;
    const { doneAt: _d, assignedAt: _a, planSeq: _p, ...rest } = task;
    const stored: BoardTask = Object.freeze({
      ...rest,
      ...(doneAt !== undefined ? { doneAt } : {}),
      ...(assignedAt !== undefined ? { assignedAt } : {}),
      ...(planSeq !== undefined ? { planSeq } : {}),
    });
    this.index.put(stored);
    return stored;
  }
  /** 把一行已经落盘（或回放出来）的记录折叠进内存。 */
  fold(record: BoardRecord, seq: number): BoardChange {
    this.version = seq;
    this.snapshot = undefined;
    switch (record.type) {
      case "task-added": {
        const task = this.#store(record.task, record.at);
        this.nextTask += 1;
        return Object.freeze({ ...record, task, seq });
      }
      case "task-updated": {
        const task = this.#store(
          record.task ?? applyPatch(this.tasks.get(record.taskId)!, record.patch, record.at),
          record.at,
        );
        return Object.freeze({ ...record, task, seq });
      }
      case "tasks-planned": {
        const tasks = record.tasks.map((task) => this.#store({ ...task, planSeq: seq }, record.at));
        this.nextTask += tasks.length;
        return Object.freeze({ ...record, tasks: Object.freeze(tasks), seq });
      }
      case "tasks-cancelled": {
        for (const id of record.taskIds) {
          const task = this.tasks.get(id)!;
          this.#store(
            {
              ...task,
              status: "cancelled",
              updatedAt: record.at,
              ...(id === record.taskId && record.note !== undefined ? { note: record.note } : {}),
            },
            record.at,
          );
        }
        return Object.freeze({ ...record, seq });
      }
      default: {
        const notice = record.notice;
        if (record.type === "notice-added") {
          this.noticeOrder.push(notice);
          this.nextNotice += 1;
        } else {
          const index = this.noticeOrder.findIndex((item) => item.id === notice.id);
          this.noticeOrder[index] = notice;
        }
        this.notices.set(notice.id, notice);
        this.noticeList = undefined;
        this.noticeVersion = seq;
        const active = this.noticeOrder.filter((item) => !item.withdrawnAt).slice(-BOARD_DIGEST_MAX_NOTICES);
        this.digest = Object.freeze({
          version: seq,
          notices: Object.freeze(active),
          text: active.map(noticeLine).join("\n"),
        });
        return Object.freeze({ ...record, seq });
      }
    }
  }
}

/** 按 `patch` 改出新的任务：`null` 是去掉这个字段。`updatedAt` 是这次变化的时间。 */
function applyPatch(task: BoardTask, patch: BoardTaskPatch, at: string): BoardTask {
  const next: Record<string, unknown> = { ...task, updatedAt: at };
  for (const key of PATCH_KEYS) {
    const value = patch[key];
    if (value === undefined) continue;
    if (value === null) delete next[key];
    else next[key] = value;
  }
  return next as BoardTask;
}

function validActor(actor: BoardActor | undefined): actor is BoardActor {
  if (!actor || typeof actor !== "object") return false;
  if (actor.kind === "coordinator") return true;
  return actor.kind === "worker" && typeof actor.agentId === "string" && actor.agentId.length > 0;
}
const sameActor = (a: BoardActor, b: BoardActor) =>
  a.kind === "coordinator" ? b.kind === "coordinator" : b.kind === "worker" && a.agentId === b.agentId;

/**
 * 看板服务（V1-05）。每个 Space 一份 `board.jsonl`（通用追加存储：顺序号、校验和、串行写、截掉写了一半的尾行）；
 * 当前状态在内存里折叠，第一次用到这个 Space 时载入。权限由这里检查，不满足时抛写明原因的 `BoardPermissionError`。
 * 看板的变化不叫醒任何人；通知文字摘要只在通知变化时重算，`noticeDigest` 只读内存。
 */
export class BoardManager implements SpaceBoardService {
  readonly #boards = new Map<string, SpaceBoard>();
  readonly #loading = new Map<string, Promise<SpaceBoard>>();
  readonly #listeners = new Map<string, Set<(change: BoardChange) => void>>();
  readonly #forgotten = new Set<string>();
  #disposed = false;
  constructor(private readonly options: BoardOptions) {}

  #t(name: BoardTextName, variables?: ContextTextVariables): string {
    return boardText(name, variables, this.options.getText);
  }
  #describe(actor: BoardActor): string {
    return actor.kind === "coordinator"
      ? this.#t("authorCoordinator")
      : this.#t("authorWorker", { agentId: actor.agentId });
  }
  #text(value: unknown, key: string, max: number, options: { readonly allowEmpty?: boolean } = {}): string {
    if (typeof value !== "string" || (!options.allowEmpty && !value.trim()))
      throw new SpaceServiceError("INVALID_ARGUMENT", this.#t(options.allowEmpty ? "argString" : "argEmpty", { key }));
    if (value.length > max)
      throw new SpaceServiceError("INVALID_ARGUMENT", this.#t("tooLong", { key, length: value.length, max }));
    return value;
  }

  #assertId(spaceId: string): void {
    if (!/^spc_[A-Za-z0-9_-]{1,120}$/.test(spaceId))
      throw new SpaceServiceError("INVALID_ARGUMENT", this.#t("invalidSpaceId", { spaceId }));
  }

  #board(spaceId: string): Promise<SpaceBoard> {
    this.#assertId(spaceId);
    if (this.#disposed) return Promise.reject(new SpaceServiceError("NOT_FOUND", this.#t("serviceStopped")));
    if (this.#forgotten.has(spaceId))
      return Promise.reject(new SpaceServiceError("NOT_FOUND", this.#t("boardDeleted", { spaceId })));
    const loaded = this.#boards.get(spaceId);
    if (loaded) return Promise.resolve(loaded);
    let loading = this.#loading.get(spaceId);
    if (!loading) {
      const board = new SpaceBoard(spaceId, this.options.dataRoot);
      loading = board.log
        .open((record, seq) => {
          board.fold(record, seq);
        })
        .then(() => {
          this.#boards.set(spaceId, board);
          return board;
        })
        .finally(() => this.#loading.delete(spaceId));
      this.#loading.set(spaceId, loading);
    }
    return loading;
  }

  /** 同一个 Space 的写入排队：每次决定都看到上一次写完后的状态。 */
  async #write<T>(spaceId: string, run: (board: SpaceBoard) => Promise<T>): Promise<T> {
    const board = await this.#board(spaceId);
    const next = board.queue.then(() => run(board));
    board.queue = next.catch(() => undefined);
    return next;
  }

  async #append(board: SpaceBoard, body: BoardRecordBody, by: BoardActor): Promise<void> {
    const record: BoardRecord = { ...body, at: (this.options.now?.() ?? new Date()).toISOString(), by };
    let change: BoardChange | undefined;
    await board.log.append(record, (written, seq) => {
      change = board.fold(written, seq);
    });
    this.#emit(board.spaceId, change!);
  }

  #emit(spaceId: string, change: BoardChange): void {
    for (const listener of [...(this.#listeners.get(spaceId) ?? [])]) {
      try {
        listener(change);
      } catch (error) {
        this.options.onError?.(error);
      }
    }
  }

  #coordinator(actor: BoardActor, action: BoardPermissionAction, denied: BoardTextName): void {
    if (!validActor(actor)) throw new SpaceServiceError("INVALID_ARGUMENT", this.#t("actorRequired"));
    if (actor.kind !== "coordinator") throw new BoardPermissionError(action, this.#t(denied));
  }

  /** 能往下挂任务的上级：没取消、没做完、没派给人（分组，或者还待派的任务），各级上级也都没取消。 */
  #parent(board: SpaceBoard, parentId: unknown): BoardTask {
    if (typeof parentId !== "string" || !parentId.trim())
      throw new SpaceServiceError("INVALID_ARGUMENT", this.#t("argEmpty", { key: "parent" }));
    const parent = board.tasks.get(parentId);
    if (!parent) throw new SpaceServiceError("NOT_FOUND", this.#t("taskNotFound", { taskId: parentId }));
    if (parent.status === "cancelled" || board.index.pathOf(parentId).some((task) => task.status === "cancelled"))
      throw new SpaceServiceError("CONFLICT", this.#t("parentCancelled", { taskId: parentId }));
    if (parent.status === "done")
      throw new SpaceServiceError("CONFLICT", this.#t("parentDone", { taskId: parentId }));
    if (parent.status !== "planned")
      throw new SpaceServiceError(
        "CONFLICT",
        this.#t("parentAssigned", { taskId: parentId, assignee: parent.assignee ?? "" }),
      );
    return parent;
  }

  #room(board: SpaceBoard, adding: number): void {
    if (board.index.unfinished + adding > BOARD_MAX_UNFINISHED_TASKS)
      throw new SpaceServiceError(
        "CONFLICT",
        this.#t("tooManyUnfinished", { max: BOARD_MAX_UNFINISHED_TASKS, unfinished: board.index.unfinished }),
      );
  }

  #depth(board: SpaceBoard, parent: BoardTask | undefined, height: number): void {
    const depth = (parent ? board.index.depthOf(parent.id) : 0) + height;
    if (depth > BOARD_MAX_DEPTH)
      throw new SpaceServiceError("INVALID_ARGUMENT", this.#t("tooDeep", { max: BOARD_MAX_DEPTH, depth }));
  }

  async read(spaceId: string): Promise<BoardSnapshot> {
    const board = await this.#board(spaceId);
    board.snapshot ??= Object.freeze({
      spaceId,
      version: board.version,
      tasks: Object.freeze([...board.tasks.values()]),
      notices: Object.freeze([...board.noticeOrder]),
    });
    return board.snapshot;
  }

  async notices(spaceId: string): Promise<readonly BoardNotice[]> {
    const board = await this.#board(spaceId);
    return (board.noticeList ??= Object.freeze([...board.noticeOrder]));
  }

  #view(board: SpaceBoard, task: BoardTask, extra: Pick<BoardTaskView, "depth" | "path"> = {}): BoardTaskView {
    const rollup = board.index.rollupOf(task.id);
    return Object.freeze({
      task,
      status: board.index.statusOf(task.id)!,
      ...(rollup ? { rollup } : {}),
      children: board.index.childrenOf(task.id).length,
      ...extra,
    });
  }

  #path(board: SpaceBoard, taskId: string): readonly BoardTaskRef[] {
    return Object.freeze(board.index.pathOf(taskId).map((task) => Object.freeze({ id: task.id, title: task.title })));
  }

  /** 一层的子任务：没做完的在前，做完和取消的在后，各自按编号排。 */
  #ordered(board: SpaceBoard, parent: string | undefined): readonly string[] {
    const open: string[] = [];
    const finished: string[] = [];
    for (const id of board.index.childrenOf(parent)) {
      board.index.work += 1;
      (FINISHED.has(board.index.statusOf(id)!) ? finished : open).push(id);
    }
    return finished.length ? open.concat(finished) : open;
  }

  /**
   * 看板的一部分。`children` 和 `task` 只碰要返回的那几层，工作量和看板上的任务总数无关；
   * `search` 过一遍全部任务（查某个成员没做完的任务除外，那个有索引）。
   */
  async query(spaceId: string, query: BoardQuery): Promise<BoardQueryResult> {
    const board = await this.#board(spaceId);
    if (!query || typeof query !== "object") throw new SpaceServiceError("INVALID_ARGUMENT", this.#t("queryInvalid"));
    const done = (tasks: readonly BoardTaskView[], nextCursor?: string): BoardQueryResult =>
      Object.freeze({
        version: board.version,
        summary: board.index.summary,
        tasks: Object.freeze(tasks),
        ...(nextCursor !== undefined ? { nextCursor } : {}),
      });
    if (query.kind === "task") {
      const task = board.tasks.get(query.taskId);
      if (!task) throw new SpaceServiceError("NOT_FOUND", this.#t("taskNotFound", { taskId: String(query.taskId) }));
      return done([this.#view(board, task, { path: this.#path(board, task.id) })]);
    }
    const limit = this.#int(query.limit, "limit", BOARD_QUERY_DEFAULT_LIMIT, 1, BOARD_QUERY_MAX_LIMIT);
    const offset = query.cursor === undefined ? 0 : Number(query.cursor);
    if (!Number.isSafeInteger(offset) || offset < 0)
      throw new SpaceServiceError("INVALID_ARGUMENT", this.#t("cursorInvalid"));
    const page: BoardTaskView[] = [];
    let seen = 0;
    let more = false;
    /** 收一条；返回 false 表示这一页满了，后面还有。 */
    const take = (view: () => BoardTaskView): boolean => {
      seen += 1;
      if (seen <= offset) return true;
      if (page.length === limit) {
        more = true;
        return false;
      }
      page.push(view());
      return true;
    };
    if (query.kind === "children") {
      if (query.under !== undefined && !board.tasks.has(query.under))
        throw new SpaceServiceError("NOT_FOUND", this.#t("taskNotFound", { taskId: String(query.under) }));
      const depth = this.#int(query.depth, "depth", 1, 1, BOARD_QUERY_MAX_DEPTH);
      const walk = (parent: string | undefined, level: number): boolean => {
        for (const id of this.#ordered(board, parent)) {
          if (!take(() => this.#view(board, board.tasks.get(id)!, { depth: level }))) return false;
          if (level < depth && !walk(id, level + 1)) return false;
        }
        return true;
      };
      walk(query.under, 1);
    } else if (query.kind === "search") {
      if (query.status !== undefined && !BOARD_TASK_STATUSES.includes(query.status))
        throw new SpaceServiceError(
          "INVALID_ARGUMENT",
          this.#t("statusInvalid", { statuses: BOARD_TASK_STATUSES.join("、") }),
        );
      if (query.assignee !== undefined && typeof query.assignee !== "string")
        throw new SpaceServiceError("INVALID_ARGUMENT", this.#t("argString", { key: "assignee" }));
      const indexed = query.assignee !== undefined && query.status !== undefined && ASSIGNED.has(query.status);
      const candidates = indexed ? board.index.openOf(query.assignee!) : board.tasks.values();
      for (const task of candidates) {
        if (!indexed) board.index.work += 1;
        if (query.assignee !== undefined && task.assignee !== query.assignee) continue;
        // 分组的状态是算出来的，按状态找的是具体的任务，不把分组算进去。
        if (query.status !== undefined && (task.status !== query.status || board.index.isGroup(task.id))) continue;
        if (!take(() => this.#view(board, task, { path: this.#path(board, task.id) }))) break;
      }
    } else throw new SpaceServiceError("INVALID_ARGUMENT", this.#t("queryInvalid"));
    return done(page, more ? String(offset + limit) : undefined);
  }

  #int(value: unknown, key: string, fallback: number, min: number, max: number): number {
    if (value === undefined) return fallback;
    if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max)
      throw new SpaceServiceError("INVALID_ARGUMENT", this.#t("intRange", { key, min, max }));
    return value;
  }

  addTask(spaceId: string, actor: BoardActor, input: BoardTaskInput): Promise<BoardTask> {
    return this.#write(spaceId, async (board) => {
      this.#coordinator(actor, "add-task", "addTaskDenied");
      const title = this.#text(input.title, "title", BOARD_TITLE_MAX_CHARS).trim();
      const detail = this.#text(input.detail ?? "", "detail", BOARD_DETAIL_MAX_CHARS, { allowEmpty: true });
      const assignee = this.#text(input.assignee, "assignee", 200).trim();
      const parent = input.parent === undefined ? undefined : this.#parent(board, input.parent);
      this.#depth(board, parent, 1);
      this.#room(board, 1);
      const at = (this.options.now?.() ?? new Date()).toISOString();
      const id = `T${board.nextTask}`;
      const task: BoardTask = {
        id,
        title,
        detail,
        ...(parent ? { parent: parent.id } : {}),
        assignee,
        status: "assigned",
        createdAt: at,
        updatedAt: at,
      };
      await this.#append(board, { type: "task-added", task }, actor);
      return board.tasks.get(id)!;
    });
  }

  /** 一次建一批嵌套的任务，都是待派：整批写成一行，要么都在要么都不在。编号按先上后下、从左到右给。 */
  planTasks(spaceId: string, actor: BoardActor, input: BoardPlanInput): Promise<BoardPlanResult> {
    return this.#write(spaceId, async (board) => {
      this.#coordinator(actor, "plan-tasks", "planDenied");
      if (!input || typeof input !== "object" || !Array.isArray(input.tasks) || input.tasks.length === 0)
        throw new SpaceServiceError("INVALID_ARGUMENT", this.#t("planEmpty"));
      const parent = input.parent === undefined ? undefined : this.#parent(board, input.parent);
      const at = (this.options.now?.() ?? new Date()).toISOString();
      const tasks: BoardTask[] = [];
      let chars = 0;
      let height = 0;
      const build = (nodes: readonly BoardPlanNode[], parentId: string | undefined, level: number): BoardPlannedNode[] =>
        nodes.map((node) => {
          if (!node || typeof node !== "object" || Array.isArray(node))
            throw new SpaceServiceError("INVALID_ARGUMENT", this.#t("planNodeInvalid"));
          const unknown = Object.keys(node).filter((key) => key !== "title" && key !== "detail" && key !== "children");
          if (unknown.length)
            throw new SpaceServiceError("INVALID_ARGUMENT", this.#t("planNodeKeys", { keys: unknown.join("、") }));
          if (node.children !== undefined && !Array.isArray(node.children))
            throw new SpaceServiceError("INVALID_ARGUMENT", this.#t("planNodeInvalid"));
          if (tasks.length === BOARD_PLAN_MAX_TASKS)
            throw new SpaceServiceError("INVALID_ARGUMENT", this.#t("planTooMany", { max: BOARD_PLAN_MAX_TASKS }));
          const title = this.#text(node.title, "title", BOARD_TITLE_MAX_CHARS).trim();
          const detail = this.#text(node.detail ?? "", "detail", BOARD_DETAIL_MAX_CHARS, { allowEmpty: true });
          chars += title.length + detail.length;
          if (chars > BOARD_PLAN_MAX_CHARS)
            throw new SpaceServiceError("INVALID_ARGUMENT", this.#t("planTooLong", { max: BOARD_PLAN_MAX_CHARS }));
          height = Math.max(height, level);
          const id = `T${board.nextTask + tasks.length}`;
          tasks.push({
            id,
            title,
            detail,
            ...(parentId !== undefined ? { parent: parentId } : {}),
            status: "planned",
            createdAt: at,
            updatedAt: at,
          });
          const children = node.children?.length ? build(node.children, id, level + 1) : undefined;
          return { id, title, ...(children ? { children } : {}) };
        });
      const planned = build(input.tasks, parent?.id, 1);
      this.#depth(board, parent, height);
      this.#room(board, tasks.length);
      await this.#append(board, { type: "tasks-planned", ...(parent ? { parent: parent.id } : {}), tasks }, actor);
      return { ...(parent ? { parent: parent.id } : {}), count: tasks.length, tasks: planned };
    });
  }

  /** 把一条已有的任务派给成员：待派的变成已派，已经派了的改派（状态回到已派）。 */
  assignTask(
    spaceId: string,
    actor: BoardActor,
    taskId: string,
    assignee: string,
  ): Promise<{ task: BoardTask; previous: BoardTask }> {
    return this.#write(spaceId, async (board) => {
      this.#coordinator(actor, "assign-task", "assignDenied");
      const previous = board.tasks.get(taskId);
      if (!previous) throw new SpaceServiceError("NOT_FOUND", this.#t("taskNotFound", { taskId: String(taskId) }));
      const to = this.#text(assignee, "assignee", 200).trim();
      if (board.index.childrenOf(taskId).length > 0)
        throw new SpaceServiceError("CONFLICT", this.#t("groupAssignee", { taskId }));
      if (FINISHED.has(previous.status))
        throw new SpaceServiceError("CONFLICT", this.#t("assignFinished", { taskId, status: previous.status }));
      if (previous.assignee === to) return { task: previous, previous };
      const task = await this.#change(board, actor, previous, { ...previous, assignee: to, status: "assigned" });
      return { task, previous };
    });
  }

  updateTask(spaceId: string, actor: BoardActor, taskId: string, patch: BoardTaskPatch): Promise<BoardTask> {
    return this.#write(spaceId, async (board) => {
      if (!validActor(actor)) throw new SpaceServiceError("INVALID_ARGUMENT", this.#t("actorRequired"));
      const task = board.tasks.get(taskId);
      if (!task) throw new SpaceServiceError("NOT_FOUND", this.#t("taskNotFound", { taskId }));
      if (!patch || typeof patch !== "object")
        throw new SpaceServiceError("INVALID_ARGUMENT", this.#t("patchRequired"));
      const keys = PATCH_KEYS.filter((key) => patch[key] !== undefined);
      if (keys.length === 0) throw new SpaceServiceError("INVALID_ARGUMENT", this.#t("patchEmpty"));
      if (actor.kind === "worker") {
        if (task.assignee !== actor.agentId)
          throw new BoardPermissionError(
            "update-task",
            task.assignee === undefined
              ? this.#t("workerUnassignedTask", { taskId })
              : this.#t("workerOthersTask", { taskId, assignee: task.assignee }),
          );
        const forbidden = keys.filter((key) => key !== "status" && key !== "note");
        if (forbidden.length)
          throw new BoardPermissionError("update-task", this.#t("workerFields", { fields: forbidden.join("、") }));
        if (patch.status === "planned") throw new BoardPermissionError("update-task", this.#t("workerPlanned"));
      }
      const next: { -readonly [K in keyof BoardTask]: BoardTask[K] } = { ...task };
      if (patch.title !== undefined) next.title = this.#text(patch.title, "title", BOARD_TITLE_MAX_CHARS).trim();
      if (patch.detail !== undefined)
        next.detail = this.#text(patch.detail, "detail", BOARD_DETAIL_MAX_CHARS, { allowEmpty: true });
      if (patch.note !== undefined)
        next.note = this.#text(patch.note, "note", BOARD_NOTE_MAX_CHARS, { allowEmpty: true });
      if (patch.status !== undefined) {
        if (!BOARD_TASK_STATUSES.includes(patch.status))
          throw new SpaceServiceError(
            "INVALID_ARGUMENT",
            this.#t("statusInvalid", { statuses: BOARD_TASK_STATUSES.join("、") }),
          );
        next.status = patch.status;
      }
      if (patch.assignee === null) {
        // 收回：没做完的回到待派；做完或取消了的只是去掉负责人。
        delete next.assignee;
        if (patch.status === undefined && ASSIGNED.has(task.status)) next.status = "planned";
      } else if (patch.assignee !== undefined) {
        next.assignee = this.#text(patch.assignee, "assignee", 200).trim();
        if (patch.status === undefined && task.status === "planned") next.status = "assigned";
      }
      if (next.status === "planned") {
        if (typeof patch.assignee === "string")
          throw new SpaceServiceError("INVALID_ARGUMENT", this.#t("plannedWithAssignee", { taskId }));
        delete next.assignee;
      }
      if (patch.parent === null) delete next.parent;
      else if (patch.parent !== undefined) next.parent = this.#text(patch.parent, "parent", 200);
      return this.#change(board, actor, task, next);
    });
  }

  /** 检查改完之后还合不合规矩，再把变了的字段写成一行。什么都没变就不写：重试同一个修改不算新的变化。 */
  async #change(board: SpaceBoard, actor: BoardActor, task: BoardTask, next: BoardTask): Promise<BoardTask> {
    const taskId = task.id;
    const hasChildren = board.index.childrenOf(taskId).length > 0;
    if (hasChildren) {
      if (next.assignee !== undefined) throw new SpaceServiceError("CONFLICT", this.#t("groupAssignee", { taskId }));
      if (next.status !== "planned" && next.status !== "cancelled")
        throw new SpaceServiceError("CONFLICT", this.#t("groupStatus", { taskId }));
    }
    if (ASSIGNED.has(next.status) && next.assignee === undefined)
      throw new SpaceServiceError("CONFLICT", this.#t("assigneeRequired", { taskId }));
    if (next.parent !== task.parent && next.parent !== undefined) {
      if (board.tasks.has(next.parent) && board.index.isWithin(next.parent, taskId))
        throw new SpaceServiceError("INVALID_ARGUMENT", this.#t("moveIntoSelf", { taskId, parent: next.parent }));
      this.#depth(board, this.#parent(board, next.parent), board.index.heightOf(taskId));
    }
    if (task.status === "cancelled" && next.status !== "cancelled") {
      if (board.index.pathOf(taskId).some((ancestor) => ancestor.status === "cancelled"))
        throw new SpaceServiceError("CONFLICT", this.#t("underCancelled", { taskId }));
    }
    if (FINISHED.has(task.status) && !FINISHED.has(next.status)) this.#room(board, 1);
    const changed = PATCH_KEYS.filter((key) => next[key] !== task[key]);
    if (changed.length === 0) return task;
    if (hasChildren && next.status === "cancelled" && task.status !== "cancelled") {
      // 取消一个分组：下面没做完的一起取消，做完的不动。一行记录，要么都取消要么都没取消。
      const others = changed.filter((key) => key !== "status" && key !== "note");
      if (others.length)
        throw new SpaceServiceError("INVALID_ARGUMENT", this.#t("groupCancelFields", { taskId, fields: others.join("、") }));
      const taskIds = [
        taskId,
        ...board.index
          .descendantsOf(taskId)
          .filter((item) => !FINISHED.has(item.status))
          .map((item) => item.id),
      ];
      await this.#append(
        board,
        { type: "tasks-cancelled", taskId, taskIds, ...(changed.includes("note") ? { note: next.note } : {}) },
        actor,
      );
    } else {
      const patch = Object.fromEntries(changed.map((key) => [key, next[key] ?? null])) as BoardTaskPatch;
      await this.#append(board, { type: "task-updated", taskId, patch }, actor);
    }
    return board.tasks.get(taskId)!;
  }

  postNotice(spaceId: string, actor: BoardActor, body: string): Promise<BoardNotice> {
    return this.#write(spaceId, async (board) => {
      if (!validActor(actor)) throw new SpaceServiceError("INVALID_ARGUMENT", this.#t("actorRequired"));
      const noticeText = this.#text(body, "text", BOARD_NOTICE_MAX_CHARS).trim();
      const notice: BoardNotice = Object.freeze({
        id: `N${board.nextNotice}`,
        text: noticeText,
        author: Object.freeze({ ...actor }),
        createdAt: (this.options.now?.() ?? new Date()).toISOString(),
      });
      await this.#append(board, { type: "notice-added", notice }, actor);
      return notice;
    });
  }

  withdrawNotice(spaceId: string, actor: BoardActor, noticeId: string): Promise<BoardNotice> {
    return this.#write(spaceId, async (board) => {
      if (!validActor(actor)) throw new SpaceServiceError("INVALID_ARGUMENT", this.#t("actorRequired"));
      const notice = board.notices.get(noticeId);
      if (!notice) throw new SpaceServiceError("NOT_FOUND", this.#t("noticeNotFound", { noticeId }));
      if (notice.withdrawnAt) throw new SpaceServiceError("CONFLICT", this.#t("noticeAlreadyWithdrawn", { noticeId }));
      if (actor.kind === "worker" && !sameActor(actor, notice.author))
        throw new BoardPermissionError(
          "withdraw-notice",
          this.#t("withdrawOthers", { noticeId, author: this.#describe(notice.author) }),
        );
      const withdrawn: BoardNotice = Object.freeze({
        ...notice,
        withdrawnAt: (this.options.now?.() ?? new Date()).toISOString(),
      });
      await this.#append(board, { type: "notice-withdrawn", noticeId, notice: withdrawn }, actor);
      return withdrawn;
    });
  }

  /** 这个成员名下没做完的任务，和这些任务直接所在的分组的进度。走成员索引，工作量和看板上的任务总数无关。 */
  async openWorkOf(spaceId: string, agentId: string): Promise<BoardOpenWork> {
    const board = await this.#board(spaceId);
    const tasks = board.index.openOf(agentId);
    const lastDone = board.index.lastDoneOf(agentId);
    const groups = new Map<string, BoardGroupRef>();
    for (const task of lastDone ? [...tasks, lastDone] : tasks) {
      if (task.parent === undefined || groups.has(task.parent)) continue;
      const parent = board.tasks.get(task.parent);
      const rollup = board.index.rollupOf(task.parent);
      if (!parent || !rollup) continue;
      groups.set(
        parent.id,
        Object.freeze({
          id: parent.id,
          title: parent.title,
          done: rollup.done,
          total: rollup.total,
          planned: rollup.planned,
        }),
      );
    }
    return Object.freeze({
      tasks: Object.freeze(tasks),
      groups: Object.freeze([...groups.values()]),
      ...(lastDone ? { lastDone } : {}),
    });
  }

  /** 索引到现在碰过多少条任务（见 `TaskIndex.work`）。只给规模用例用：比较小看板和大看板上同一个操作的这个数。 */
  indexWork(spaceId: string): number {
    return this.#boards.get(spaceId)?.index.work ?? 0;
  }

  /** 只读内存，每次模型请求都会调用，工作量和会话长短、看板大小都无关。还没载入的 Space 返回空（先用 `read` 载入）。 */
  noticeDigest(spaceId: string): BoardNoticeDigest {
    return this.#boards.get(spaceId)?.digest ?? EMPTY_DIGEST;
  }

  observe(spaceId: string, listener: (change: BoardChange) => void): Unsubscribe {
    this.#assertId(spaceId);
    let listeners = this.#listeners.get(spaceId);
    if (!listeners) this.#listeners.set(spaceId, (listeners = new Set()));
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
      if (!listeners.size && this.#listeners.get(spaceId) === listeners) this.#listeners.delete(spaceId);
    };
  }

  async forget(spaceId: string): Promise<void> {
    this.#assertId(spaceId);
    this.#forgotten.add(spaceId);
    const pending = this.#loading.get(spaceId);
    if (pending) await pending.catch(() => undefined);
    const board = this.#boards.get(spaceId);
    this.#boards.delete(spaceId);
    this.#listeners.delete(spaceId);
    if (board) {
      await board.queue;
      await board.log.close();
    }
  }

  /** 关闭所有已载入的看板文件（插件卸载时）。 */
  async dispose(): Promise<void> {
    this.#disposed = true;
    await Promise.allSettled([...this.#loading.values()]);
    const boards = [...this.#boards.values()];
    this.#boards.clear();
    this.#listeners.clear();
    for (const board of boards) {
      await board.queue;
      await board.log.close();
    }
  }
}

export function createBoardService(options: BoardOptions): BoardManager {
  return new BoardManager(options);
}
