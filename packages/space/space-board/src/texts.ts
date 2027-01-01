import type { BoardNotice, ContextTextGetter, ContextTextRegistration, ContextTextVariables } from "@actspace/shared";
import { SPACE_BOARD_PLUGIN_ID } from "./manifest.js";

/**
 * 给模型看的文字集中在这里：看板服务返回给模型的错误。通知怎么写进对话由 `tool-space` 的上下文来源负责（带成员名字），
 * 那里的文字登记在 tool-space 的 `texts.ts`。每条错误写清楚是什么问题、下一步怎么做。
 */
export const BOARD_TEXTS = {
  actorRequired: "看板写入需要说明是谁在写。",
  addTaskDenied: "只有协调 Agent 能往看板上加任务。成员发现额外的活，用 message_agents 告诉协调 Agent，由它来派。",
  planDenied: "只有协调 Agent 能在看板上计划任务。成员发现额外的活，用 message_agents 告诉协调 Agent。",
  assignDenied: "只有协调 Agent 能派任务。",
  taskNotFound: "看板上没有任务 {{taskId}}。先用 board_read 看看有哪些任务编号。",
  planEmpty: "tasks 至少要有一条任务。",
  planNodeInvalid: "tasks 里的每一项都要是对象：title 必填，detail 和 children（同样结构的数组）可选。",
  planNodeKeys: "tasks 里的任务只能有 title、detail、children，不能有 {{keys}}。这里只建任务不派人，派人用 assign_task。",
  planTooMany: "一次最多计划 {{max}} 条任务。先建上面几层，再分几次往各个分组下面加。",
  planTooLong: "这一批任务的标题和具体要求加起来超过 {{max}} 个字符。分几次建，或者把具体要求留到派任务时再写。",
  tooDeep: "任务树最多 {{max}} 层，这样会到第 {{depth}} 层。把任务挂到更上面的分组。",
  tooManyUnfinished: "看板上没做完的任务已经有 {{unfinished}} 条，最多 {{max}} 条。先把做完的标成 done、不做的取消，再加新的。",
  parentCancelled: "任务 {{taskId}} 或者它的上级已经取消，不能往它下面加任务。",
  parentDone: "任务 {{taskId}} 已经做完，不能往它下面加任务。新的活另建一条。",
  parentAssigned:
    "任务 {{taskId}} 已经派给 {{assignee}}，派出去的任务不能再往下拆。要拆的话先用 board_update 把它的 status 改成 planned 收回来。",
  groupAssignee: "任务 {{taskId}} 下面有子任务，不能直接派人。把它下面的任务派出去。",
  groupStatus:
    "任务 {{taskId}} 下面有子任务，它的状态是从子任务算出来的，不能直接改。整组不做了可以把 status 改成 cancelled。",
  groupCancelFields: "取消任务 {{taskId}} 和它下面的任务时只能带 note，不能同时改 {{fields}}。",
  assigneeRequired: "任务 {{taskId}} 还没有派给成员，不能改成这个状态。先用 assign_task 派出去。",
  assignFinished:
    "任务 {{taskId}} 的状态是 {{status}}，不能再派。要重做的话先用 board_update 把 status 改成 planned。",
  plannedWithAssignee: "任务 {{taskId}} 改成 planned 就是收回来不派人，不能同时指定负责人。",
  moveIntoSelf: "不能把任务 {{taskId}} 挪到它自己下面的 {{parent}} 里。",
  underCancelled: "任务 {{taskId}} 的上级已经取消。先把上级的 status 改回 planned，再改这一条。",
  workerUnassignedTask:
    "任务 {{taskId}} 还没有派给任何人。成员只能改派给自己的任务；想做这条的话，用 message_agents 告诉协调 Agent。",
  workerPlanned: "成员不能把任务改成 planned。做不了的话把 status 改成 blocked 并在 note 里写原因，由协调 Agent 收回或改派。",
  queryInvalid: "看板查询的参数不对。",
  cursorInvalid: "cursor 不对。用上一次返回的 nextCursor。",
  intRange: "{{key}} 必须是 {{min}} 到 {{max}} 之间的整数。",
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
  planNodeKeys: ["keys"],
  planTooMany: ["max"],
  planTooLong: ["max"],
  tooDeep: ["max", "depth"],
  tooManyUnfinished: ["unfinished", "max"],
  parentCancelled: ["taskId"],
  parentDone: ["taskId"],
  parentAssigned: ["taskId", "assignee"],
  groupAssignee: ["taskId"],
  groupStatus: ["taskId"],
  groupCancelFields: ["taskId", "fields"],
  assigneeRequired: ["taskId"],
  assignFinished: ["taskId", "status"],
  plannedWithAssignee: ["taskId"],
  moveIntoSelf: ["taskId", "parent"],
  underCancelled: ["taskId"],
  workerUnassignedTask: ["taskId"],
  intRange: ["key", "min", "max"],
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
