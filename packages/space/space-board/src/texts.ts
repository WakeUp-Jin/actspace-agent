import type { BoardNotice, ContextTextGetter, ContextTextRegistration, ContextTextVariables } from "@actspace/shared";
import { SPACE_BOARD_PLUGIN_ID } from "./manifest.js";

/**
 * 给模型看的文字集中在这里：看板服务返回给模型的错误。通知怎么写进对话由 `tool-space` 的上下文来源负责（带成员名字），
 * 那里的文字登记在 tool-space 的 `texts.ts`。每条错误写清楚是什么问题、下一步怎么做。
 */
export const BOARD_TEXTS = {
  actorRequired: "看板写入需要说明是谁在写。",
  addTaskDenied: "只有协调 Agent 能往看板上加任务。成员发现额外的活，用 message_agents 告诉协调 Agent，由它来派。",
  taskNotFound: "看板上没有任务 {{taskId}}。先用 board_read 看看有哪些任务编号。",
  patchRequired: "没有给出要改的内容。",
  patchEmpty: "没有任何要改的字段，至少填一项。",
  workerOthersTask:
    "任务 {{taskId}} 派给了 {{assignee}}。成员只能改派给自己的任务；这条需要改的话，用 message_agents 告诉协调 Agent。",
  workerFields: "成员只能改任务的 status 和 note，不能改 {{fields}}。标题、详情、负责人请协调 Agent 来改。",
  statusInvalid: "status 只能是 {{statuses}} 之一。",
  noticeNotFound: "看板上没有通知 {{noticeId}}。先用 board_read 看看有哪些通知编号。",
  noticeAlreadyWithdrawn: "通知 {{noticeId}} 已经撤回过了。",
  withdrawOthers: "通知 {{noticeId}} 是 {{author}} 发的。成员只能撤回自己发的通知；这条请协调 Agent 来撤回。",
  authorCoordinator: "协调 Agent",
  authorWorker: "成员 {{agentId}}",
  argEmpty: "{{key}} 必须是非空的字符串。",
  argString: "{{key}} 必须是字符串。",
  tooLong: "{{key}} 太长（{{length}} 个字符，最多 {{max}} 个），请缩短后再写。",
  invalidSpaceId: "Space 编号不对：{{spaceId}}。",
  boardDeleted: "Space {{spaceId}} 的看板已经随 Space 一起删除。",
  serviceStopped: "看板服务已经关闭。",
} as const;
export type BoardTextName = keyof typeof BOARD_TEXTS;

const IDS = Object.freeze(
  Object.fromEntries(
    (Object.keys(BOARD_TEXTS) as BoardTextName[]).map((name) => [
      name,
      `message/space-board/${name.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)}`,
    ]),
  ) as Record<BoardTextName, string>,
);
const VARIABLES: Readonly<Partial<Record<BoardTextName, readonly string[]>>> = Object.freeze({
  taskNotFound: ["taskId"],
  workerOthersTask: ["taskId", "assignee"],
  workerFields: ["fields"],
  statusInvalid: ["statuses"],
  noticeNotFound: ["noticeId"],
  noticeAlreadyWithdrawn: ["noticeId"],
  withdrawOthers: ["noticeId", "author"],
  authorWorker: ["agentId"],
  argEmpty: ["key"],
  argString: ["key"],
  tooLong: ["key", "length", "max"],
  invalidSpaceId: ["spaceId"],
  boardDeleted: ["spaceId"],
});

export const TEXTS = (Object.keys(BOARD_TEXTS) as BoardTextName[]).map((name) => ({
  id: IDS[name],
  text: BOARD_TEXTS[name],
  variables: VARIABLES[name] ?? [],
  resident: false,
  owner: { kind: "builtin" as const, pluginId: SPACE_BOARD_PLUGIN_ID },
})) satisfies readonly ContextTextRegistration[];

/** 渲染一条文字：有登记表就用登记表（Harness 工程师可以改），没有就用这里的默认文字。 */
export function boardText(
  name: BoardTextName,
  variables: ContextTextVariables = {},
  getText?: ContextTextGetter,
): string {
  if (getText) return getText(IDS[name], variables);
  return BOARD_TEXTS[name].replace(/\{\{(\w+)\}\}/g, (_, key: string) =>
    Object.hasOwn(variables, key) ? String(variables[key]) : "",
  );
}

/** `BoardNoticeDigest.text` 里每条通知一行，没有成员名字可查时用 agentId。 */
export function noticeLine(notice: BoardNotice): string {
  const author = notice.author.kind === "coordinator" ? BOARD_TEXTS.authorCoordinator : notice.author.agentId;
  return `- ${notice.id} · ${author} · ${notice.createdAt}：${notice.text}`;
}
