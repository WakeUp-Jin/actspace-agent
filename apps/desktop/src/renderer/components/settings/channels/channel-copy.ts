import type { ChannelState } from "@actspace/shared";

/**
 * 渠道页的文字（V1-07 第 7.1、7.2 节）。来源名、分流的「群」「仓库」来自来源的字段表；
 * 这里只放字段表里没有的、按来源写的话。没有映射的来源用通用的话。
 */

/** 没接入时第二行的一句话（第 7.1 节）。 */
const BLURB: Readonly<Record<string, string>> = {
  feishu: "机器人收到的私聊和群里 @ 它的消息",
  email: "白名单里的人发来的邮件",
  github: "仓库里的 PR、评论和审阅",
};
export const channelBlurb = (kind: string, displayName: string): string => BLURB[kind] ?? `${displayName}来的消息`;

/** 接入页标题下的一句说明（第 7.2 节只写了飞书，邮件和 GitHub 照同一个句式）。 */
const INTRO: Readonly<Record<string, string>> = {
  feishu: "在飞书开放平台建一个应用、打开机器人能力，把凭据填到这里。",
  email: "填邮箱地址和授权码，收白名单里的人发来的邮件。",
  github: "填用户名和访问令牌，收仓库里的 PR、评论和审阅。",
};
export const channelIntro = (kind: string, displayName: string): string => INTRO[kind] ?? `把${displayName}的凭据填到这里。`;

/** 帮助链接；只有飞书有。 */
export const CHANNEL_HELP: Readonly<Record<string, { readonly label: string; readonly href: string }>> = {
  feishu: {
    label: "怎么建应用",
    href: "https://open.feishu.cn/document/home/introduction-to-custom-app-development/self-built-application-development-process",
  },
};

/** 「消息送到」下面的提示；邮件不写。 */
const SPACE_HINT: Readonly<Record<string, string>> = {
  feishu: "私聊和没单独指定的群，都进这个 Space。",
  github: "没单独指定的仓库，都进这个 Space。",
};
export const channelSpaceHint = (kind: string): string | undefined => SPACE_HINT[kind];

/** 「允许回复」的提示。 */
const REPLY_HINT: Readonly<Record<string, string>> = {
  feishu: "协调 Agent 可以在私聊和群里回复收到的消息。",
  email: "协调 Agent 可以回复邮件。",
  github: "协调 Agent 可以在 PR 下回复。",
};
export const channelReplyHint = (kind: string): string => REPLY_HINT[kind] ?? "协调 Agent 可以回复收到的消息。";

/** 分流列表在拿到可选项之前的说明（飞书）。 */
export const ROUTE_WAITING = "填好 App ID 和 App Secret、点「检查连接」后，这里列出机器人所在的群。";

export const routeTitle = (label: string): string => `按${label}指定`;
export const routeHint = (label: string): string => `某个${label}的消息送到别的 Space。一条消息只进一个 Space，不会两边都回。`;
export const ROUTE_GONE = "机器人已不在这个群";
export const ROUTE_DEFAULT = "跟默认走";

/** 渠道状态标签（第 7.1 节）和颜色。状态是「文字加颜色」，不另加图标。 */
export const CHANNEL_STATE_LABEL: Readonly<Record<ChannelState, string>> = {
  connected: "已连接",
  connecting: "连接中",
  error: "出错",
  idle: "还没选 Space",
  "space-archived": "Space 已归档",
};
export const CHANNEL_STATE_CLASS: Readonly<Record<ChannelState, string>> = {
  connected: "text-operational",
  connecting: "text-text-faint",
  error: "text-on-danger",
  idle: "text-warning",
  "space-archived": "text-warning",
};
