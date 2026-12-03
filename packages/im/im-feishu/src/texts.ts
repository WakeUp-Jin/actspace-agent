import type { ContextTextRegistration } from "@actspace/shared";

/** 给模型看的文字集中在这里，登记到 `context.texts`（owner 是本插件）。来源只整理事件正文，不对模型说话：外部事件的包装和「不可信」那一句由订阅模块统一加，所以这里没有要登记的条目。 */
export const TEXTS = [] as const satisfies readonly ContextTextRegistration[];

/** 外部事件正文里的占位文字：收不到的内容用一句话说明。来源不添加指令，也不加「不可信」包装，那一句由订阅模块统一加。 */
export const SOURCE_TEXTS = Object.freeze({
  image: "[对方发来一张图片，现在收不到图片内容]",
  unsupported: "[对方发来文件或其他类型的消息，现在收不到这部分内容]",
});
