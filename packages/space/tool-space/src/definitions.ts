import type { RuntimeJsonValue } from "@actspace/shared/runtime-v2";
import { BOARD_MAX_DEPTH, BOARD_QUERY_MAX_DEPTH, BOARD_QUERY_MAX_LIMIT, BOARD_TASK_STATUSES } from "@actspace/shared";

/**
 * Space 工具里「服务器 Agent 也要用」的那几个的定义：名字、说明、参数 schema、给模型看的文字。
 * 不依赖任何服务：本机的 `tool-space` 和服务器上的 `tool-space-remote` 从这里取同一份，只有执行不同
 * （本机调 Space 服务，服务器走反向通道）。说明文字在 `texts.ts` 里登记到 `context.texts`，默认值就是这里的常量。
 */

export type SpaceToolSchema = {
  readonly properties: Readonly<Record<string, Readonly<Record<string, RuntimeJsonValue>>>>;
  readonly required: readonly string[];
};
export type SpaceToolDefinition = {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: {
    readonly type: "object";
    readonly properties: SpaceToolSchema["properties"];
    readonly required: readonly string[];
    readonly additionalProperties: false;
  };
  /** 只读工具可以和别的工具并行。 */
  readonly readOnly: boolean;
};

export const MESSAGE_AGENTS_DESCRIPTION =
  "给当前 Space 的一个或几个成员发消息，发完无需等待回复。对方的回复会作为新消息到你这里。to 是数组，每项填成员 id、名字（名字唯一时），或者 coordinator（协调 Agent）。text 写要说的话：对方看不到你的对话，背景和希望对方做什么都要写清楚。对方正在做事时，消息插在它两步之间；对方空闲时会被叫醒。Space 已归档、收信人不在这个 Space 里或者消息没送到时返回错误。协调 Agent 要派任务请用 assign_task，它会同时在看板上记一条。";
export const BOARD_READ_DESCRIPTION =
  "读当前 Space 的共享看板。只读，不会叫醒任何人。任务是一棵树：任务下面可以有子任务，有子任务的是分组，它的状态和进度（progress：做完、总数、卡住）是从下面的任务算出来的。不带参数时返回第一层的任务、整块看板各状态的任务数（summary）、你自己名下没做完的任务（mine）和通知。under 填任务编号，读它下面的子任务；depth 是往下几层，1 到 3，默认 1。taskId 读一条任务的全部内容：具体要求（detail）、上级路径和直接子任务。status 和 assignee（成员 id 或名字）在整棵树里找任务，每条带上级路径；status 取 planned（待派）、assigned（已派）、in-progress（进行中）、done（做完）、blocked（卡住）、cancelled（已取消）。列表里的任务不带 detail，要看用 taskId。一次最多返回 limit 条（默认 50，最多 200），没做完的排在前面；还有更多时返回 nextCursor，把它填进 cursor 读下一页。section 填 tasks、notices 或 all，只要其中一部分时用；includeWithdrawn 填 true 时通知里也包含已撤回的。对话里只带最新 20 条有效通知，更早的用它读。";
export const BOARD_UPDATE_DESCRIPTION =
  "改看板，op 选一种。update_task：改任务，taskId 必填，再填 status 和/或 note；status 取 assigned（已派）、in-progress（进行中）、done（做完）、blocked（卡住）、cancelled（已取消），note 写一句进展或结果，卡住时写原因。成员只能改派给自己的任务的 status 和 note。协调 Agent 还可以改 title、detail；用 parent 把任务连同下面的子任务挪到另一条任务下面（填任务编号，填空字符串挪到第一层）；把 status 改成 planned（待派）收回一条派出去的任务。有子任务的任务状态是算出来的，不能直接改，只能改成 cancelled，下面没做完的会一起取消。改派不在这里，用 assign_task 填 taskId。post_notice：发一条通知，text 写要大家知道的事，它会出现在每个成员的对话里。withdraw_notice：撤回通知，noticeId 必填；成员只能撤回自己发的。看板的变化不会叫醒任何人；要人去做事，用 message_agents 发消息。";
/** 服务器 Agent 的 send_file：服务器 → 电脑。 */
export const SEND_FILE_TO_COMPUTER_DESCRIPTION =
  "把服务器工作区里的一个普通文件发到电脑，放进当前 Space 的库里。path 填文件路径（在工作区里，不能是目录或符号链接，不超过 20 MiB）；description 可选，一句话写这个文件是什么。发到固定的地方，不需要审批。返回「已发到电脑，在库里。」和库里的路径。电脑不在线、文件不合规或超过大小时返回错误，没有发出去。";
/** 协调 Agent 的 send_file：电脑 → 服务器成员。 */
export const SEND_FILE_TO_SERVER_DESCRIPTION =
  "来访成员把服务器工作区的普通文件发回所属 Space 的库，填写 path 并省略 to。协调 Agent 把本机普通文件发给 Space 里的服务器成员，必须填写 to。path 填 Space 工作目录或库里的文件（不能是目录，不超过 20 MiB）；to 填服务器成员的名字或 id，只能是这个 Space 里开着的服务器成员；description 可选，写这个文件是什么。协调 Agent 发出的文件落在服务器工作区的 actspace-received/<Space 名>/ 下，重名会在文件名后加序号，不需要审批。返回它在服务器上的路径：服务器成员读不到你的对话，要在 message_agents 的消息里把路径告诉它。";

/** 返回给模型的固定句子，两边用同一份。 */
export const SEND_FILE_RESULTS = Object.freeze({
  sentToComputer: "已发到电脑，在库里。",
  computerOffline: "对方不在线",
  computerTimeout: "对方没有回应，结果未知。",
});

const plain = (name: string, description: string, schema: SpaceToolSchema, readOnly = false): SpaceToolDefinition =>
  Object.freeze({
    name,
    description,
    inputSchema: Object.freeze({
      type: "object" as const,
      properties: schema.properties,
      required: schema.required,
      additionalProperties: false as const,
    }),
    readOnly,
  });

export const MESSAGE_AGENTS_DEFINITION = plain("message_agents", MESSAGE_AGENTS_DESCRIPTION, {
  properties: { to: { type: "array", minItems: 1, items: { type: "string" } }, text: { type: "string", minLength: 1 } },
  required: ["to", "text"],
});
export const BOARD_READ_DEFINITION = plain(
  "board_read",
  BOARD_READ_DESCRIPTION,
  {
    properties: {
      section: { type: "string", enum: ["tasks", "notices", "all"] },
      under: { type: "string" },
      depth: { type: "integer", minimum: 1, maximum: BOARD_QUERY_MAX_DEPTH },
      taskId: { type: "string" },
      assignee: { type: "string" },
      status: { type: "string", enum: [...BOARD_TASK_STATUSES] },
      limit: { type: "integer", minimum: 1, maximum: BOARD_QUERY_MAX_LIMIT },
      cursor: { type: "string" },
      includeWithdrawn: { type: "boolean" },
    },
    required: [],
  },
  true,
);
export const BOARD_UPDATE_DEFINITION = plain("board_update", BOARD_UPDATE_DESCRIPTION, {
  properties: {
    op: { type: "string", enum: ["update_task", "post_notice", "withdraw_notice"] },
    taskId: { type: "string" },
    status: { type: "string", enum: [...BOARD_TASK_STATUSES] },
    note: { type: "string" },
    title: { type: "string" },
    detail: { type: "string" },
    parent: { type: "string" },
    text: { type: "string" },
    noticeId: { type: "string" },
  },
  required: ["op"],
});
/** `board_plan` 里一条任务的 schema，写到树的最大深度为止：最底下一层没有 `children`。 */
function planNode(levels: number): Readonly<Record<string, RuntimeJsonValue>> {
  return {
    type: "object",
    properties: {
      title: { type: "string", minLength: 1 },
      detail: { type: "string" },
      ...(levels > 1 ? { children: { type: "array", items: planNode(levels - 1) } } : {}),
    },
    required: ["title"],
  };
}
/** `board_plan` 的参数。只有协调 Agent 有这个工具，服务器成员和命令行没有。 */
export const BOARD_PLAN_SCHEMA: SpaceToolSchema = Object.freeze({
  properties: {
    parent: { type: "string" },
    tasks: { type: "array", minItems: 1, items: planNode(BOARD_MAX_DEPTH) },
  },
  required: ["tasks"],
});
export const SEND_FILE_TO_COMPUTER_DEFINITION = plain("send_file", SEND_FILE_TO_COMPUTER_DESCRIPTION, {
  properties: { path: { type: "string", minLength: 1 }, description: { type: "string" } },
  required: ["path"],
});
export const SEND_FILE_TO_SERVER_DEFINITION = plain("send_file", SEND_FILE_TO_SERVER_DESCRIPTION, {
  properties: { path: { type: "string", minLength: 1 }, to: { type: "string", minLength: 1 }, description: { type: "string" } },
  required: ["path", "to"],
});

/** 服务器 Agent（Worker）要的四个，按工具名取。 */
export const SERVER_WORKER_TOOL_DEFINITIONS: readonly SpaceToolDefinition[] = Object.freeze([
  MESSAGE_AGENTS_DEFINITION,
  BOARD_READ_DEFINITION,
  BOARD_UPDATE_DEFINITION,
  SEND_FILE_TO_COMPUTER_DEFINITION,
]);
