import type {
  BoardTask,
  ContextTextGetter,
  ContextTextRegistration,
  ContextTextVariables,
  SpaceResultNotice,
  SpaceResultOutcome,
} from "@actspace/shared";
import { SPACE_PLUGIN_ID } from "./manifest.js";

/**
 * 给模型看的固定文字：消息包装、结果通知、各服务返回给模型的错误，以及只读会话的拒绝文字。
 * 都登记到 `context.texts`（owner 是本插件），Harness 工程师可以追加或覆盖。
 */
export const SPACE_TEXTS = {
  /** 别的成员发来的消息；值已经转义过，所以正文里的尖括号不会冒充包装。 */
  agentMessage: '<agent_message from="{{name}}" role="{{role}}">\n{{text}}\n</agent_message>',
  senderUser: "用户",
  senderCoordinator: "协调 Agent",
  // 结果通知：成员每做完一轮，系统放进协调 Agent 信箱的内容。
  resultDone:
    "成员 {{name}} 做完了一轮。\n它这一轮最后的回复：\n{{reply}}\n它名下还没做完的任务：{{tasks}}{{details}}\n先看结果合不合要求；任务状态和实际对不上，就用 board_update 改正。",
  resultFailed:
    "成员 {{name}} 这一轮失败了。\n它最后的回复：\n{{reply}}\n它名下还没做完的任务：{{tasks}}{{details}}\n先弄清原因，再决定：用 message_agents 让它继续，或者换一个成员接手。",
  resultStepLimit:
    "成员 {{name}} 卡住了：这一轮到了步数上限，没有做完。\n它最后的回复：\n{{reply}}\n它名下还没做完的任务：{{tasks}}{{details}}\n要它接着做，用 message_agents 发消息；也可以把任务拆小、换人。",
  resultApprovalWait:
    "成员 {{name}} 卡住了：它在等用户批准一个操作，已经等了 10 分钟，这一轮还没结束。\n它最后的回复：\n{{reply}}\n它名下还没做完的任务：{{tasks}}{{details}}\n批准要用户来做。如果这件事是外部事件触发的，可以先用 reply_external 告诉对方需要负责人批准。",
  resultStopped:
    "成员 {{name}} 被用户停下了。\n它最后的回复：\n{{reply}}\n它名下还没做完的任务：{{tasks}}{{details}}\n用户停下它，多半有原因；要不要让它继续，由你判断。",
  resultInterrupted:
    "成员 {{name}} 的这一轮因应用退出或服务重启被打断了。符合条件时服务会自动续跑，后续结果会自动通知你。无需在本轮等待，不要重复派工。\n它最后的回复：\n{{reply}}\n它名下还没做完的任务：{{tasks}}{{details}}",
  resultFailure: "\n失败原因：{{failure}}",
  resultTruncated: "\n回复已截断，完整记录在：{{path}}",
  resultNoTasks: "无",
  // 任务在别的任务下面时，带上那条上级现在的进度；上级下面还有没派人的任务，单独提醒一行。
  resultTaskGroup: "（{{group}} {{done}}/{{total}}）",
  resultLastDone: "\n它最近做完的任务：{{task}}",
  resultGroupPlanned: "\n{{group}} 下面还有 {{count}} 条任务没有派给任何人，要做就用 assign_task 派出去。",
  // 只读会话：用户往已归档的 Space、或不再是成员的会话里发消息时看到的拒绝。
  admissionArchived: "Space「{{name}}」已归档，这条工作记录只能看。恢复这个 Space 后才能继续发消息。",
  admissionGone: "这条会话所属的 Space 已经删除，这条工作记录只能看。",
  admissionNotMember:
    "这条会话已经不是 Space「{{name}}」的{{role}}会话（成员被移除了，或者这个 Agent 已被删除），这条工作记录只能看。",
  admissionRoleCoordinator: "协调",
  admissionRoleMember: "成员",
  // 各服务返回给模型的错误。
  resultSenderGone: "发出这条结果的成员已经不在这个 Space 里。",
  recipientRequired: "至少要选一个收信人。",
  senderNotMember: "发信的人已经不在这个 Space 里，不能发消息。",
  recipientNotMember: "收信人不在这个 Space 里（成员已被移除，或者名字写错了）。先看对话里的成员名单。",
  deliveryFailed: "没能把消息送到会话 {{sessionId}}（打不开，或者写不进去），消息没有发出。稍后再试。",
  guidanceRequired: "新建局部 Agent 要写 guidance，也就是它的工作指引。",
  memberNameTaken:
    "这个 Space 里已经有成员叫「{{name}}」。名字写这个成员负责的范围：和已有成员是同一块就把活派给已有成员，是更具体的一部分就把这部分写进名字。",
  keepNotMember: "只有这个 Space 现在的成员才能提议留下。",
  keepAlreadyGlobal: "这个 Agent 已经是全局 Agent，不用再提议留下。",
  spaceNotFound: "Space {{id}} 不存在。",
  spaceArchived: "Space「{{name}}」已归档，不能发消息或改成员。先恢复它。",
  agentNotFound: "名册里没有 Agent {{id}}。",
  agentNotGlobal: "只有名册里的全局 Agent 才能加进 Space；局部 Agent 只属于它自己的 Space，不能加进别的 Space。",
  // 服务器成员。
  serverIsHand: "{{name}} 现在是手，不收信。要用它的工具，直接调用。",
  serverTooOld: "这台服务器的版本太旧，先在服务器上运行 actspace-agent upgrade。",
  serverUnavailable: "这个应用现在连不到服务器 {{name}}（设置里没有它，或者没有服务器连接）。",
  serverOffline: "服务器 {{name}} 不在线，文件没有发送。",
  serverNoModel: "{{name}} 所在的服务器没有配置模型，只能当手。要当 Agent，先在设置 › Agent 服务器里配置模型。",
  serverMemberOnly: "{{name}} 不是这个 Space 里的服务器成员。",
  serverMemberClosed: "{{name}} 现在是手，不能收文件。要用它的工具，直接调用。",
  fileNotAllowed: "只能发 Space 工作目录或库里的普通文件：{{path}}",
  fileTooLarge: "文件超过 {{limit}} MiB，没有发送：{{path}}",
  fileCorrupt: "收到的文件和服务器给的大小或校验值对不上，没有保存。",
} as const;
export type SpaceTextName = keyof typeof SPACE_TEXTS;

const IDS: Readonly<Record<SpaceTextName, string>> = Object.freeze({
  agentMessage: "message/space/agent-message",
  senderUser: "message/space/sender/user",
  senderCoordinator: "message/space/sender/coordinator",
  resultDone: "message/space/result/done",
  resultFailed: "message/space/result/failed",
  resultStepLimit: "message/space/result/step-limit",
  resultApprovalWait: "message/space/result/approval-wait",
  resultStopped: "message/space/result/stopped",
  resultInterrupted: "message/space/result/interrupted",
  resultFailure: "message/space/result/failure",
  resultTruncated: "message/space/result/truncated",
  resultNoTasks: "message/space/result/no-tasks",
  resultTaskGroup: "message/space/result/task-group",
  resultLastDone: "message/space/result/last-done",
  resultGroupPlanned: "message/space/result/group-planned",
  admissionArchived: "message/space/admission/archived",
  admissionGone: "message/space/admission/gone",
  admissionNotMember: "message/space/admission/not-member",
  admissionRoleCoordinator: "message/space/admission/role-coordinator",
  admissionRoleMember: "message/space/admission/role-member",
  resultSenderGone: "message/space/error/result-sender-gone",
  recipientRequired: "message/space/error/recipient-required",
  senderNotMember: "message/space/error/sender-not-member",
  recipientNotMember: "message/space/error/recipient-not-member",
  deliveryFailed: "message/space/error/delivery-failed",
  guidanceRequired: "message/space/error/guidance-required",
  memberNameTaken: "message/space/error/member-name-taken",
  keepNotMember: "message/space/error/keep-not-member",
  keepAlreadyGlobal: "message/space/error/keep-already-global",
  spaceNotFound: "message/space/error/space-not-found",
  spaceArchived: "message/space/error/space-archived",
  agentNotFound: "message/space/error/agent-not-found",
  agentNotGlobal: "message/space/error/agent-not-global",
  serverIsHand: "message/space/error/server-is-hand",
  serverTooOld: "message/space/error/server-too-old",
  serverUnavailable: "message/space/error/server-unavailable",
  serverOffline: "message/space/error/server-offline",
  serverNoModel: "message/space/error/server-no-model",
  serverMemberOnly: "message/space/error/server-member-only",
  serverMemberClosed: "message/space/error/server-member-closed",
  fileNotAllowed: "message/space/error/file-not-allowed",
  fileTooLarge: "message/space/error/file-too-large",
  fileCorrupt: "message/space/error/file-corrupt",
});
const VARIABLES: Readonly<Partial<Record<SpaceTextName, readonly string[]>>> = Object.freeze({
  agentMessage: ["name", "role", "text"],
  resultDone: ["name", "reply", "tasks", "details"],
  resultFailed: ["name", "reply", "tasks", "details"],
  resultStepLimit: ["name", "reply", "tasks", "details"],
  resultApprovalWait: ["name", "reply", "tasks", "details"],
  resultStopped: ["name", "reply", "tasks", "details"],
  resultInterrupted: ["name", "reply", "tasks", "details"],
  resultFailure: ["failure"],
  resultTruncated: ["path"],
  resultTaskGroup: ["group", "done", "total"],
  resultLastDone: ["task"],
  resultGroupPlanned: ["group", "count"],
  admissionArchived: ["name"],
  admissionNotMember: ["name", "role"],
  deliveryFailed: ["sessionId"],
  memberNameTaken: ["name"],
  spaceNotFound: ["id"],
  spaceArchived: ["name"],
  agentNotFound: ["id"],
  serverIsHand: ["name"],
  serverUnavailable: ["name"],
  serverOffline: ["name"],
  serverNoModel: ["name"],
  serverMemberOnly: ["name"],
  serverMemberClosed: ["name"],
  fileNotAllowed: ["path"],
  fileTooLarge: ["limit", "path"],
});

export const TEXTS = (Object.keys(SPACE_TEXTS) as SpaceTextName[]).map((name) => ({
  id: IDS[name],
  text: SPACE_TEXTS[name],
  variables: VARIABLES[name] ?? [],
  resident: false,
  owner: { kind: "builtin" as const, pluginId: SPACE_PLUGIN_ID },
})) satisfies readonly ContextTextRegistration[];

/** 渲染一条文字：有登记表就用登记表，没有就用这里的默认文字。 */
export function spaceText(
  name: SpaceTextName,
  variables: ContextTextVariables = {},
  getText?: ContextTextGetter,
): string {
  if (getText) return getText(IDS[name], variables);
  return SPACE_TEXTS[name].replace(/\{\{(\w+)\}\}/g, (_, key: string) =>
    Object.hasOwn(variables, key) ? String(variables[key]) : "",
  );
}

export function escapeXml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}
export function agentMessage(name: string, role: string, text: string, getText?: ContextTextGetter): string {
  return spaceText("agentMessage", { name: escapeXml(name), role, text: escapeXml(text) }, getText);
}

const RESULT_TEXT: Readonly<Record<SpaceResultOutcome, SpaceTextName>> = Object.freeze({
  done: "resultDone",
  failed: "resultFailed",
  "step-limit": "resultStepLimit",
  "approval-wait": "resultApprovalWait",
  stopped: "resultStopped",
  interrupted: "resultInterrupted",
});
export function resultText(notice: SpaceResultNotice, getText?: ContextTextGetter): string {
  const failure = notice.failure ? spaceText("resultFailure", { failure: notice.failure }, getText) : "";
  const truncated = notice.truncated
    ? spaceText("resultTruncated", { path: notice.transcriptPath ?? notice.sessionId }, getText)
    : "";
  const groups = new Map((notice.taskGroups ?? []).map((group) => [group.id, group]));
  const line = (task: BoardTask): string => {
    const group = task.parent === undefined ? undefined : groups.get(task.parent);
    const progress = group
      ? spaceText("resultTaskGroup", { group: `${group.id} ${group.title}`, done: group.done, total: group.total }, getText)
      : "";
    return `${task.id}: ${task.title}${progress}`;
  };
  // 最近做完的那条只在它有上级时才提：提它是为了带出上级的进度，第一层的任务没有这个可说。
  const done = notice.lastDoneTask;
  const lastDone =
    done?.parent !== undefined && groups.has(done.parent) ? spaceText("resultLastDone", { task: line(done) }, getText) : "";
  const planned = [...groups.values()]
    .filter((group) => group.planned > 0)
    .map((group) => spaceText("resultGroupPlanned", { group: `${group.id} ${group.title}`, count: group.planned }, getText))
    .join("");
  return spaceText(
    RESULT_TEXT[notice.outcome],
    {
      name: notice.agentName,
      reply: notice.lastReply,
      tasks: `${notice.openTasks.map(line).join("；") || spaceText("resultNoTasks", {}, getText)}${lastDone}${planned}`,
      details: `${failure}${truncated}`,
    },
    getText,
  );
}

/** 只读会话拒绝写入的原因（用户往已归档的 Space 或已不是成员的会话发消息时看到）。 */
export function admissionText(
  key: "archived" | "gone" | "notMember",
  variables: ContextTextVariables = {},
  getText?: ContextTextGetter,
): string {
  if (key === "notMember") {
    const role = variables.role === "coordinator" ? "admissionRoleCoordinator" : "admissionRoleMember";
    return spaceText("admissionNotMember", { name: variables.name ?? "", role: spaceText(role, {}, getText) }, getText);
  }
  return spaceText(key === "archived" ? "admissionArchived" : "admissionGone", variables, getText);
}
