/**
 * 会话区只挂载末尾的一段轮次，这里是算这一段的纯函数。
 *
 * 一轮挂载一次要解析 Markdown、建几十到几百个节点，切换会话的耗时和挂载的轮数成正比；挂着的轮越多，流式时每一帧的
 * 样式和布局也越贵（`content-visibility` 只省掉视口外的排版和绘制）。Host 一页只给 20 轮，但会话开着的时候已加载的轮
 * 只增不减：一直聊、往上翻过历史，都会越攒越多。所以已加载的轮里只挂载从某一轮到末尾的这一段，更早的留在数据里，
 * 往上翻到已挂载内容的顶附近时分批挂回来，回到底部时收回（什么时候挂回、收回见 `use-conversation-scroll.ts`）。
 *
 * 末尾这一段也不是一次挂上的：打开会话的那一帧只挂视口里放得下的几轮（`openingTurns`），剩下的等主线程空下来再补
 * （`fillMountedTurns`）。视口里本来就只看得见几轮，其余的不用抢在第一帧之前。
 */

/** 打开会话、回到底部时挂载末尾这么多轮。和 Host 一页的轮数一样。 */
export const MOUNTED_TURNS = 20;
/**
 * 往上翻到已挂载的第一轮附近时，一次再挂回这么多轮。
 * 挂回是在滚动事件里同步做的，耗时和这个数成正比（一轮约 4 毫秒）：一次 20 轮要卡 70 到 90 毫秒，5 轮在一帧左右。
 */
export const MOUNT_STEP = 5;
/**
 * 最矮的一轮（一行提问、一行回复）连同它和下一轮的间距有这么高：142px 的一轮加 28px 的间距，在真实界面里量的。
 * 只用来估视口里最多放得下几轮。样式改了、一轮变得更矮时，第一帧可能填不满视口，要重新量。
 */
export const MIN_TURN_PITCH_PX = 170;

/**
 * 打开会话的那一帧挂载几轮：全是最矮的轮时视口里放得下的轮数，再加一轮，不超过末尾一段。
 * 多加的一轮让挂上的内容比视口高出不止回底按钮出现的距离，第一帧之后不用再为「没有滚动的余地」补一次。
 *
 * `viewportHeight` 是会话区的高度；还没量过（0）就不猜，整段一次挂上。
 */
export function openingTurns(viewportHeight: number): number {
  if (!(viewportHeight > 0)) return MOUNTED_TURNS;
  return Math.min(MOUNTED_TURNS, Math.ceil(viewportHeight / MIN_TURN_PITCH_PX) + 1);
}

export type MountedTurns = {
  readonly sessionId: string | null;
  /** 第一个挂载的轮。`null` 表示从已加载的第一轮起全部挂载，Host 之后补回来的更早一页也跟着挂载。 */
  readonly firstId: string | null;
  /** 打开会话或上一次收回时挂载的第一轮：排在它前面的都是后来挂回来、补回来的历史。还没有轮次时是 `null`。 */
  readonly openId: string | null;
};

type TurnRef = { readonly id: string };

/** 末尾 `MOUNTED_TURNS` 轮从哪个下标开始。 */
export function tailStart(count: number): number {
  return Math.max(0, count - MOUNTED_TURNS);
}

function firstIdAt(turns: readonly TurnRef[], index: number): string | null {
  return index <= 0 ? null : turns[index].id;
}

/** 打开一个会话：先挂载末尾 `count` 轮。比末尾一段少的时候，剩下的用 `fillMountedTurns` 补。 */
export function openMountedTurns(sessionId: string | null, turns: readonly TurnRef[], count = MOUNTED_TURNS): MountedTurns {
  const start = Math.max(0, turns.length - count);
  return { sessionId, firstId: firstIdAt(turns, start), openId: turns[start]?.id ?? null };
}

/**
 * `id` 这一轮的下标；`null` 是 0。`hint` 记着上次的位置，没有前插和删除时不用扫描。
 * 这一轮已经不在了（回退、编辑重发删掉了它）返回 -1。
 */
export function turnIndexOf(turns: readonly TurnRef[], id: string | null, hint: { current: number }): number {
  if (id === null) return 0;
  if (turns[hint.current]?.id !== id) hint.current = turns.findIndex((turn) => turn.id === id);
  return hint.current;
}

/** 往上再挂回 `MOUNT_STEP` 轮。已经从头挂载了返回原对象。 */
export function expandMountedTurns(state: MountedTurns, turns: readonly TurnRef[], from: number): MountedTurns {
  if (from <= 0) return state;
  return { ...state, firstId: firstIdAt(turns, Math.max(0, from - MOUNT_STEP)) };
}

/**
 * 末尾一段还没挂齐时，往上再补 `MOUNT_STEP` 轮，最多补到挂齐。已经挂齐、或者挂得更多，返回原对象。
 * 不改 `openId`：补上的轮排在打开时挂载的轮前面，和挂回来的历史一样不播入场动画。
 */
export function fillMountedTurns(state: MountedTurns, turns: readonly TurnRef[], from: number): MountedTurns {
  const start = tailStart(turns.length);
  if (from <= start) return state;
  return { ...state, firstId: firstIdAt(turns, Math.max(start, from - MOUNT_STEP)) };
}

/** 收回到末尾一段。只收不放：现在挂载的已经不比末尾一段多，返回原对象。 */
export function collapseMountedTurns(state: MountedTurns, turns: readonly TurnRef[], from: number): MountedTurns {
  const start = tailStart(turns.length);
  if (start <= from) return state;
  return { ...state, firstId: firstIdAt(turns, start), openId: turns[start].id };
}

/** 把 `index` 这一轮和它后面的都挂上。它已经挂载了、或者不在列表里，返回原对象。 */
export function revealMountedTurn(state: MountedTurns, turns: readonly TurnRef[], from: number, index: number): MountedTurns {
  if (index < 0 || index >= from) return state;
  return { ...state, firstId: firstIdAt(turns, index) };
}
