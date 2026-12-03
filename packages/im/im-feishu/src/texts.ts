import type { ContextTextRegistration } from "@actspace/shared";

/** 给模型看的文字集中在这里，登记到 `context.texts`（owner 是本插件）。骨架阶段还没有文字；I 按做出来的行为写。 */
export const TEXTS = [] as const satisfies readonly ContextTextRegistration[];

/** 外部事件正文占位草稿，交 I 统一审校；来源不添加指令或不可信包装。 */
export const SOURCE_TEXTS = Object.freeze({ image: "[图片，第一版不接收]", unsupported: "[文件或其他消息，第一版不接收]" });
