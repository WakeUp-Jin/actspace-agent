import {
  BOARD_LIVE_TASK_STATUSES,
  BOARD_OPEN_TASK_STATUSES,
  EMPTY_BOARD_ROLLUP,
  boardTaskNumber,
  rollupStatus,
  type BoardRollup,
  type BoardTask,
  type BoardTaskStatus,
} from "@actspace/shared";

type Counts = { -readonly [K in keyof BoardRollup]: number };
/** 根这一层在各张表里用的键：整块看板当成一个看不见的上级。 */
const ROOT = "";
const NO_IDS: readonly string[] = Object.freeze([]);
const UNFINISHED: ReadonlySet<BoardTaskStatus> = new Set(["planned", "assigned", "in-progress", "blocked"]);
const OPEN: ReadonlySet<BoardTaskStatus> = new Set(BOARD_OPEN_TASK_STATUSES);

const sameCounts = (a: BoardRollup, b: BoardRollup): boolean =>
  a.total === b.total && BOARD_LIVE_TASK_STATUSES.every((status) => a[status] === b[status]);

/**
 * 一个 Space 的任务索引：按上级找子任务，按成员找没做完的任务，每条任务下面没取消的叶子按状态的计数。
 * 规则和 `@actspace/shared` 的 `buildBoardTree` 一样，那边每次从头算，这里每次变化只改这一条和它的各级上级
 * （树最多 6 层），所以改一条叶子、查一个成员名下的任务，工作量都和看板上的任务总数无关。
 */
export class TaskIndex {
  readonly tasks = new Map<string, BoardTask>();
  /** 上级 → 直接子任务的编号，按编号排。 */
  readonly #children = new Map<string, string[]>();
  /** 上级 → 各个子任务贡献的计数之和。 */
  readonly #sub = new Map<string, Counts>();
  /** 上级 → 没取消的直接子任务有几条。 */
  readonly #live = new Map<string, number>();
  /** 成员 → 名下还没做完的任务编号。 */
  readonly #open = new Map<string, Set<string>>();
  /** 成员 → 他最近一次改成做完的任务编号。 */
  readonly #lastDone = new Map<string, string>();
  /** 写进去的状态是待派、已派、进行中、卡住的任务有几条（含分组）。 */
  unfinished = 0;
  /** 碰过多少条任务。只给规模用例数：它比较小看板和大看板上同一个操作的这个数，不量时间。 */
  work = 0;

  get summary(): BoardRollup {
    return Object.freeze({ ...(this.#sub.get(ROOT) ?? EMPTY_BOARD_ROLLUP) });
  }
  /** 直接子任务的编号，按编号排；`undefined` 是根这一层。 */
  childrenOf(id: string | undefined): readonly string[] {
    return this.#children.get(id ?? ROOT) ?? NO_IDS;
  }
  /** 没取消，而且下面有没取消的子任务。 */
  isGroup(id: string): boolean {
    const task = this.tasks.get(id);
    return task !== undefined && task.status !== "cancelled" && (this.#live.get(id) ?? 0) > 0;
  }
  /** 分组才有。 */
  rollupOf(id: string): BoardRollup | undefined {
    return this.isGroup(id) ? Object.freeze({ ...this.#sub.get(id)! }) : undefined;
  }
  /** 显示用的状态：分组是算出来的，别的是写进去的。 */
  statusOf(id: string): BoardTaskStatus | undefined {
    const task = this.tasks.get(id);
    if (!task) return undefined;
    return this.isGroup(id) ? rollupStatus(this.#sub.get(id)!) : task.status;
  }
  /** 各级上级，从根到直接上级，不含自己。 */
  pathOf(id: string): BoardTask[] {
    const path: BoardTask[] = [];
    let parent = this.tasks.get(id)?.parent;
    while (parent !== undefined && path.length < this.tasks.size) {
      const task = this.tasks.get(parent);
      if (!task) break;
      this.work += 1;
      path.unshift(task);
      parent = task.parent;
    }
    return path;
  }
  /** 在第几层；根是 1。 */
  depthOf(id: string): number {
    return this.pathOf(id).length + 1;
  }
  /** 这条任务连同下面最深的一支有几层；叶子是 1。 */
  heightOf(id: string): number {
    let height = 1;
    for (const child of this.childrenOf(id)) height = Math.max(height, 1 + this.heightOf(child));
    return height;
  }
  /** 下面所有的任务，先上后下；不含自己。 */
  descendantsOf(id: string): BoardTask[] {
    const found: BoardTask[] = [];
    const walk = (parent: string): void => {
      for (const child of this.childrenOf(parent)) {
        this.work += 1;
        found.push(this.tasks.get(child)!);
        walk(child);
      }
    };
    walk(id);
    return found;
  }
  /** `ancestor` 是不是 `id` 自己或者它的某一级上级。 */
  isWithin(id: string, ancestor: string): boolean {
    return id === ancestor || this.pathOf(id).some((task) => task.id === ancestor);
  }
  /** 这个成员名下还没做完的任务，按编号排。 */
  openOf(agentId: string): BoardTask[] {
    const ids = this.#open.get(agentId);
    if (!ids) return [];
    this.work += ids.size;
    return [...ids].map((id) => this.tasks.get(id)!).sort((a, b) => boardTaskNumber(a.id) - boardTaskNumber(b.id));
  }

  /**
   * 这个成员最近一次做完的任务。那条任务后来被重新打开、取消或者换了人，就没有：
   * 不往前找更早做完的，那样要把他做过的任务都过一遍。
   */
  lastDoneOf(agentId: string): BoardTask | undefined {
    const id = this.#lastDone.get(agentId);
    const task = id === undefined ? undefined : this.tasks.get(id);
    return task?.status === "done" && task.assignee === agentId ? task : undefined;
  }

  /** 放进一条新任务，或者换掉一条已有的（状态、负责人、上级都可能变）。 */
  put(next: BoardTask): void {
    const prev = this.tasks.get(next.id);
    if (next.status === "done" && next.assignee !== undefined && (prev?.status !== "done" || prev.assignee !== next.assignee))
      this.#lastDone.set(next.assignee, next.id);
    const before = prev ? this.#contribution(prev) : EMPTY_BOARD_ROLLUP;
    const wasLive = prev !== undefined && prev.status !== "cancelled";
    if (prev) {
      if (UNFINISHED.has(prev.status)) this.unfinished -= 1;
      if (prev.assignee !== undefined && OPEN.has(prev.status)) {
        const open = this.#open.get(prev.assignee);
        open?.delete(prev.id);
        if (open?.size === 0) this.#open.delete(prev.assignee);
      }
    }
    this.tasks.set(next.id, next);
    if (UNFINISHED.has(next.status)) this.unfinished += 1;
    if (next.assignee !== undefined && OPEN.has(next.status)) {
      let open = this.#open.get(next.assignee);
      if (!open) this.#open.set(next.assignee, (open = new Set()));
      open.add(next.id);
    }
    const after = this.#contribution(next);
    const isLive = next.status !== "cancelled";
    const from = prev?.parent ?? ROOT;
    const to = next.parent ?? ROOT;
    if (prev && from !== to) {
      const siblings = this.#children.get(from)!;
      siblings.splice(siblings.indexOf(next.id), 1);
      if (siblings.length === 0) this.#children.delete(from);
      this.#propagate(from, before, EMPTY_BOARD_ROLLUP, wasLive ? -1 : 0);
      this.#insert(to, next.id);
      this.#propagate(to, EMPTY_BOARD_ROLLUP, after, isLive ? 1 : 0);
    } else {
      if (!prev) this.#insert(to, next.id);
      this.#propagate(to, before, after, Number(isLive) - Number(wasLive));
    }
  }

  #insert(parent: string, id: string): void {
    const siblings = this.#children.get(parent);
    if (!siblings) {
      this.#children.set(parent, [id]);
      return;
    }
    // 新任务的编号最大，直接接在后面；只有挪位置才会插到中间。
    const number = boardTaskNumber(id);
    let at = siblings.length;
    while (at > 0 && boardTaskNumber(siblings[at - 1]!) > number) at -= 1;
    siblings.splice(at, 0, id);
  }

  /** 这条任务给上级贡献的计数：取消了是零，分组是下面的和，叶子是自己这一条。 */
  #contribution(task: BoardTask): BoardRollup {
    if (task.status === "cancelled") return EMPTY_BOARD_ROLLUP;
    if ((this.#live.get(task.id) ?? 0) > 0) return { ...this.#sub.get(task.id)! };
    return { ...EMPTY_BOARD_ROLLUP, [task.status]: 1, total: 1 };
  }

  /** `parent` 的一个子任务的贡献从 `before` 变成 `after`，没取消的子任务数变了 `live`：一级一级往上改，到不再变化为止。 */
  #propagate(parent: string, before: BoardRollup, after: BoardRollup, live: number): void {
    let key = parent;
    while (live !== 0 || !sameCounts(before, after)) {
      this.work += 1;
      const task = key === ROOT ? undefined : this.tasks.get(key);
      const old = task ? this.#contribution(task) : EMPTY_BOARD_ROLLUP;
      let sub = this.#sub.get(key);
      if (!sub) this.#sub.set(key, (sub = { ...EMPTY_BOARD_ROLLUP }));
      for (const status of BOARD_LIVE_TASK_STATUSES) sub[status] += after[status] - before[status];
      sub.total += after.total - before.total;
      if (live !== 0) this.#live.set(key, (this.#live.get(key) ?? 0) + live);
      if (!task) return;
      before = old;
      after = this.#contribution(task);
      live = 0;
      key = task.parent ?? ROOT;
    }
  }
}
