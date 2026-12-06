import { AppendOnlyJsonl } from "@actspace/append-store";
import {
  BOARD_DIGEST_MAX_NOTICES,
  BOARD_OPEN_TASK_STATUSES,
  BOARD_TASK_STATUSES,
  BoardPermissionError,
  SpaceServiceError,
  homePath,
  notImplementedService,
  type BoardActor,
  type BoardChange,
  type BoardChangeBody,
  type BoardNotice,
  type BoardNoticeDigest,
  type BoardSnapshot,
  type BoardTask,
  type BoardTaskInput,
  type BoardTaskPatch,
  type ContextTextGetter,
  type ContextTextVariables,
  type SpaceBoardService,
  type Unsubscribe,
} from "@actspace/shared";
import { boardText, noticeLine, type BoardTextName } from "./texts.js";

/** 骨架：看板服务能装载，方法先抛「还没实现」。其他包的单元测试想要一个不落盘的占位时用它。 */
export function createBoardSkeleton(): SpaceBoardService {
  return notImplementedService<SpaceBoardService>(
    "space-board",
    {
      read: "async",
      addTask: "async",
      updateTask: "async",
      postNotice: "async",
      withdrawNotice: "async",
      openTasksOf: "async",
      noticeDigest: "sync",
      observe: "sync",
      forget: "async",
    },
    { observe: () => () => undefined },
  );
}

/** `board.jsonl` 里一行的内容：变化本体加时间和操作人；顺序号和校验和由追加存储写。 */
export type BoardRecord = BoardChangeBody & { readonly at: string; readonly by: BoardActor };

export const BOARD_TITLE_MAX_CHARS = 200;
export const BOARD_DETAIL_MAX_CHARS = 20_000;
export const BOARD_NOTE_MAX_CHARS = 2_000;
export const BOARD_NOTICE_MAX_CHARS = 2_000;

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

/** 一个 Space 的看板：状态在内存里折叠，写入排队，只有追加成功后才改内存。 */
class SpaceBoard {
  readonly tasks = new Map<string, BoardTask>();
  readonly notices = new Map<string, BoardNotice>();
  readonly noticeOrder: BoardNotice[] = [];
  version = 0;
  /** 最后一次影响通知的变化的顺序号：任务变化不改它，Space 里的会话据此决定要不要重放通知。 */
  noticeVersion = 0;
  nextTask = 1;
  nextNotice = 1;
  digest: BoardNoticeDigest = EMPTY_DIGEST;
  snapshot: BoardSnapshot | undefined;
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
  #validate(record: BoardRecord): void {
    const bad = (why: string): never => {
      throw new Error(`Invalid board record: ${why}`);
    };
    if (typeof record.at !== "string" || !Number.isFinite(Date.parse(record.at))) bad("at");
    if (!validActor(record.by)) bad("by");
    switch (record.type) {
      case "task-added":
        if (record.task.id !== `T${this.nextTask}`) bad(`task id ${record.task.id}, expected T${this.nextTask}`);
        return;
      case "task-updated":
        if (record.task.id !== record.taskId || !this.tasks.has(record.taskId)) bad(`unknown task ${record.taskId}`);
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
  /** 把一行已经落盘（或回放出来）的记录折叠进内存。 */
  fold(record: BoardRecord, seq: number): BoardChange {
    this.version = seq;
    this.snapshot = undefined;
    if (record.type === "task-added" || record.type === "task-updated") {
      // doneAt 不写进 board.jsonl：回放时用「第一次看到状态是 done 的那条记录的时间」算出，所以老任务也有；
      // 之前已经有就不动（做完又改回去、再做完，不更新）。
      const doneAt = this.tasks.get(record.task.id)?.doneAt ?? (record.task.status === "done" ? record.at : undefined);
      const task: BoardTask = doneAt ? { ...record.task, doneAt } : record.task;
      this.tasks.set(task.id, task);
      if (record.type === "task-added") this.nextTask += 1;
      return Object.freeze({ ...record, task, seq });
    } else {
      const notice = record.notice;
      if (record.type === "notice-added") {
        this.noticeOrder.push(notice);
        this.nextNotice += 1;
      } else {
        const index = this.noticeOrder.findIndex((item) => item.id === notice.id);
        this.noticeOrder[index] = notice;
      }
      this.notices.set(notice.id, notice);
      this.noticeVersion = seq;
      const active = this.noticeOrder.filter((item) => !item.withdrawnAt).slice(-BOARD_DIGEST_MAX_NOTICES);
      this.digest = Object.freeze({
        version: seq,
        notices: Object.freeze(active),
        text: active.map(noticeLine).join("\n"),
      });
    }
    return Object.freeze({ ...record, seq });
  }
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

  async #append(board: SpaceBoard, body: BoardChangeBody, by: BoardActor): Promise<void> {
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

  addTask(spaceId: string, actor: BoardActor, input: BoardTaskInput): Promise<BoardTask> {
    return this.#write(spaceId, async (board) => {
      if (!validActor(actor)) throw new SpaceServiceError("INVALID_ARGUMENT", this.#t("actorRequired"));
      if (actor.kind !== "coordinator") throw new BoardPermissionError("add-task", this.#t("addTaskDenied"));
      const title = this.#text(input.title, "title", BOARD_TITLE_MAX_CHARS).trim();
      const detail = this.#text(input.detail ?? "", "detail", BOARD_DETAIL_MAX_CHARS, { allowEmpty: true });
      const assignee = this.#text(input.assignee, "assignee", 200).trim();
      const at = (this.options.now?.() ?? new Date()).toISOString();
      const task: BoardTask = Object.freeze({
        id: `T${board.nextTask}`,
        title,
        detail,
        assignee,
        status: "assigned",
        createdAt: at,
        updatedAt: at,
      });
      await this.#append(board, { type: "task-added", task }, actor);
      return task;
    });
  }

  updateTask(spaceId: string, actor: BoardActor, taskId: string, patch: BoardTaskPatch): Promise<BoardTask> {
    return this.#write(spaceId, async (board) => {
      if (!validActor(actor)) throw new SpaceServiceError("INVALID_ARGUMENT", this.#t("actorRequired"));
      const task = board.tasks.get(taskId);
      if (!task) throw new SpaceServiceError("NOT_FOUND", this.#t("taskNotFound", { taskId }));
      if (!patch || typeof patch !== "object")
        throw new SpaceServiceError("INVALID_ARGUMENT", this.#t("patchRequired"));
      const keys = (["title", "detail", "assignee", "status", "note"] as const).filter(
        (key) => patch[key] !== undefined,
      );
      if (keys.length === 0) throw new SpaceServiceError("INVALID_ARGUMENT", this.#t("patchEmpty"));
      if (actor.kind === "worker") {
        if (task.assignee !== actor.agentId)
          throw new BoardPermissionError(
            "update-task",
            this.#t("workerOthersTask", { taskId, assignee: task.assignee }),
          );
        const forbidden = keys.filter((key) => key !== "status" && key !== "note");
        if (forbidden.length)
          throw new BoardPermissionError("update-task", this.#t("workerFields", { fields: forbidden.join("、") }));
      }
      const next: { -readonly [K in keyof BoardTask]: BoardTask[K] } = { ...task };
      if (patch.title !== undefined) next.title = this.#text(patch.title, "title", BOARD_TITLE_MAX_CHARS).trim();
      if (patch.detail !== undefined)
        next.detail = this.#text(patch.detail, "detail", BOARD_DETAIL_MAX_CHARS, { allowEmpty: true });
      if (patch.assignee !== undefined) next.assignee = this.#text(patch.assignee, "assignee", 200).trim();
      if (patch.status !== undefined) {
        if (!BOARD_TASK_STATUSES.includes(patch.status))
          throw new SpaceServiceError(
            "INVALID_ARGUMENT",
            this.#t("statusInvalid", { statuses: BOARD_TASK_STATUSES.join("、") }),
          );
        next.status = patch.status;
      }
      if (patch.note !== undefined)
        next.note = this.#text(patch.note, "note", BOARD_NOTE_MAX_CHARS, { allowEmpty: true });
      const unchanged =
        next.title === task.title &&
        next.detail === task.detail &&
        next.assignee === task.assignee &&
        next.status === task.status &&
        next.note === task.note;
      // A retry of the same update is not a new change: no row, no event.
      if (unchanged) return task;
      next.updatedAt = (this.options.now?.() ?? new Date()).toISOString();
      const updated: BoardTask = Object.freeze(next);
      const applied: BoardTaskPatch = Object.freeze(
        Object.fromEntries(keys.map((key) => [key, updated[key]])) as BoardTaskPatch,
      );
      await this.#append(board, { type: "task-updated", taskId, patch: applied, task: updated }, actor);
      return updated;
    });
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

  async openTasksOf(spaceId: string, agentId: string): Promise<readonly BoardTask[]> {
    const board = await this.#board(spaceId);
    return [...board.tasks.values()].filter(
      (task) => task.assignee === agentId && BOARD_OPEN_TASK_STATUSES.includes(task.status),
    );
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
