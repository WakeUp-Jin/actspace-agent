import type { ContextTextRegistration } from "@actspace/shared";

/** 给模型看的文字集中在这里，登记到 `context.texts`（owner 是本插件）。来源只整理事件正文，不对模型说话：外部事件的包装和「不可信」那一句由订阅模块统一加，所以这里没有要登记的条目。 */
export const TEXTS = [] as const satisfies readonly ContextTextRegistration[];

/** 外部事件正文里的占位文字：收不到的内容用一句话说明。来源不添加指令，也不加「不可信」包装，那一句由订阅模块统一加。 */
export const SOURCE_TEXTS = Object.freeze({
  noSubject: "（无主题）",
  unsupported: "[邮件不是纯文本，或者只有附件，现在收不到这部分内容]",
});
