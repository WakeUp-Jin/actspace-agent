import type { ContextTextRegistration } from "@actspace/shared";

/** 给模型看的文字集中在这里，登记到 `context.texts`（owner 是本插件）。来源只整理事件正文，不对模型说话：外部事件的包装和「不可信」那一句由订阅模块统一加，所以这里没有要登记的条目。 */
export const TEXTS = [] as const satisfies readonly ContextTextRegistration[];
