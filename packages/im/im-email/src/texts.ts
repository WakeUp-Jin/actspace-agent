import type { ContextTextRegistration } from "@actspace/shared";

/** 给模型看的文字集中在这里，登记到 `context.texts`（owner 是本插件）。骨架阶段还没有文字；I 按做出来的行为写。 */
export const TEXTS = [] as const satisfies readonly ContextTextRegistration[];
