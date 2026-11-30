import type { SessionSurfaceView } from "./surface.js";

/**
 * 已信任视图的标记。用 `Symbol.for` 而不是模块里的一份名单：插件副本带着自己的一份这个模块，
 * 原件和副本按同一个字符串拿到同一个符号，互相认得对方交出的视图。
 * 标记只用来跳过重复的冻结和校验，不是安全边界：进程里的代码本来就没有隔离。
 */
export const TRUSTED_SURFACE = Symbol.for("actspace.trusted-surface");

/**
 * 日志交出的对话视图（agent-context-engine.md「已信任的对话视图」）：视图、entries、条目、节点外壳都已冻结，
 * 节点字段引用日志里已校验、已深度冻结的事件 data。只有日志持有的 `SessionSurface` 会在冻结前打上标记。
 */
export type TrustedSurfaceView = SessionSurfaceView & { readonly [TRUSTED_SURFACE]: true };

/** 在冻结之前给视图打标记。只给 `SessionSurface` 用，不从包入口导出。 */
export function markTrustedSurfaceView(view: SessionSurfaceView): void {
  Object.defineProperty(view, TRUSTED_SURFACE, { value: true });
}

/** 是否日志产出的视图。形状相同、没有标记的普通对象不算。 */
export function isTrustedSurfaceView(value: unknown): value is TrustedSurfaceView {
  return typeof value === "object" && value !== null && (value as { [TRUSTED_SURFACE]?: unknown })[TRUSTED_SURFACE] === true;
}

/**
 * 对话的版本号（规范 §3.3）：日志里的对话只能追加（条数、最后一个 seq 变）或替换（replaceGeneration 加 1），
 * 所以已信任视图的版本号相同，内容就相同。不是已信任视图时退回整份转字符串。
 */
export function surfaceViewVersion(view: SessionSurfaceView): string {
  if (!isTrustedSurfaceView(view)) return JSON.stringify(view);
  const last = view.entries.at(-1);
  const lastSeq = last ? last.sourceEventSeqs.reduce((max, seq) => Math.max(max, seq), -1) : -1;
  return `${view.replaceGeneration}:${view.entries.length}:${lastSeq}`;
}
