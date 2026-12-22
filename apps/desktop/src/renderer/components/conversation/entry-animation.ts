/**
 * 入场动画只在一行刚挂载时播。
 *
 * 每一轮是 `content-visibility: auto`（`TurnView.tsx`）：视口外的轮被跳过渲染，里面各行的入场动画要等这一轮
 * 第一次被渲染出来才开始。不处理的话，往上翻历史、点轮次导航跳过去时，早就在会话里的消息会当着用户的面再淡入一遍。
 *
 * 所以一轮挂载时把当时已有的行记下来，过了入场的这段时间，把其中还没开始播的行的动画关掉：它们以后被渲染出来时
 * 直接显示。已经在播或播完的行不动；之后才挂载的行（新的回复、展开的过程）不在名单里，照常入场。
 *
 * 约定：`.message-row` 根元素上的 `animation` 只用来做入场。别的动画放在里面的元素上，否则也会被这里关掉。
 */

/** 一轮挂载后这么久之内被渲染出来的行算刚挂载，照常入场。和最长的入场动画（260ms，见各行的 `animate-[…]` 类）差不多长。 */
export const ENTRY_WINDOW_MS = 300;

interface EntryBatch {
  rows: HTMLElement[];
  /** 这段时间里开始播动画的元素。 */
  started: Set<EventTarget | null>;
}

let batch: EntryBatch | null = null;

/**
 * 挂回来的历史轮（往上翻、点导航跳过去、定位批注时才挂载的，见 `mounted-turns.ts`）挂载后调用一次：这一轮里现在已有的行都不播入场。
 * 它们早就在会话里，而且多半马上就会滚进视野，等不到 `settleEntryAnimations` 的那段时间过去。
 */
export function skipEntryAnimations(turn: Element): void {
  turn.querySelectorAll<HTMLElement>(".message-row").forEach((row) => { row.style.setProperty("animation", "none"); });
}

/** 一轮挂载后调用一次（只查 DOM，不读布局）：这一轮里现在已有的行，过了入场的时间还没开始播的，以后不再播。 */
export function settleEntryAnimations(turn: Element): void {
  const rows = Array.from(turn.querySelectorAll<HTMLElement>(".message-row"));
  if (rows.length === 0) return;
  if (!batch) {
    const current: EntryBatch = (batch = { rows: [], started: new Set() });
    const onStart = (event: Event) => current.started.add(event.target);
    document.addEventListener("animationstart", onStart, true);
    // 同一帧里挂载的轮算一批。挂载那一下可能占主线程很久，所以从画出来的第一帧起计时；那一帧之后挂载的轮另起一批。
    requestAnimationFrame(() => {
      batch = null;
      setTimeout(() => {
        // 到点后等下一帧再关：浏览器在每一帧里先派发 animationstart 再跑帧回调，主线程卡住过也不会把已经开始播的行漏记。
        requestAnimationFrame(() => {
          document.removeEventListener("animationstart", onStart, true);
          for (const row of current.rows) if (!current.started.has(row)) row.style.setProperty("animation", "none");
        });
      }, ENTRY_WINDOW_MS);
    });
  }
  batch.rows.push(...rows);
}
