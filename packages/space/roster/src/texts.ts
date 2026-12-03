import type { ContextTextRegistration } from "@actspace/shared";

/** 给模型看的文字集中在这里，登记到 `context.texts`（owner 是本插件）。名册不直接对模型说话：成员名单写进对话由 `tool-space` 负责，读自己记录的工具说明登记在 `tool-space` 的 `texts.ts`，所以这里没有要登记的条目。 */
export const TEXTS = [] as const satisfies readonly ContextTextRegistration[];
