import { createHash } from "node:crypto";
import {
  BOARD_TASK_STATUSES,
  SpaceServiceError,
  type AddMemberInput,
  type BoardActor,
  type BoardNotice,
  type BoardTask,
  type BoardTaskPatch,
  type BoardTaskStatus,
  type ContextTextGetter,
  type ContextTextVariables,
  type SpaceBoardService,
  type SpaceJsonValue,
  type SpaceParty,
  type SpaceService,
  type SpaceSessionContext,
  type SubscriptionService,
} from "@actspace/shared";
import type { RuntimeJsonValue } from "@actspace/shared/runtime-v2";
import type { ServiceOf } from "@actspace/cordis-adapter";
import { AGENT_HISTORY_TOOL, createAgentHistoryExecutor } from "@actspace/session-transcript/query";
import type { ToolBodyResult, ToolRuntimeContract } from "@actspace/tool-runtime";
import {
  BOARD_READ_DEFINITION,
  BOARD_UPDATE_DEFINITION,
  MESSAGE_AGENTS_DEFINITION,
  SEND_FILE_TO_SERVER_DEFINITION,
} from "./definitions.js";
import { COORDINATOR_ONLY_TOOLS, HISTORY_TOOL_NAME, REPORT_TO_USER_ENABLED } from "./gate.js";
import type { EngineAvailabilityService, TOOL_SPACE_TRANSCRIPT_VIEW, ToolSpaceService } from "./service-keys.js";
import { TOOL_SPACE_PLUGIN_ID } from "./manifest.js";
import { resolveText, type DraftName } from "./texts.js";

type Args = Readonly<Record<string, RuntimeJsonValue>>;
/** Renders a registered text (the registry when there is one, else the built-in default). */
type T = (name: DraftName, variables?: ContextTextVariables) => string;
type SpaceToolName =
  | "message_agents"
  | "add_member"
  | "update_member"
  | "report_to_user"
  | "suggest_keep"
  | "board_read"
  | "board_update"
  | "assign_task"
  | "reply_external"
  | "propose_subscription"
  | "send_file";
type Member = SpaceSessionContext["members"][number];
type ToolContext = { readonly deliveryId?: string; readonly sessionId: string; readonly spaceId: string; readonly info: SpaceSessionContext };

/** What the tools reach. Optional capabilities are read when called, so a Host without them still loads the plugin. */
export type SpaceToolPorts = {
  readonly spaces: Pick<SpaceService, "deliver" | "sessionContext" | "addMember" | "updateMember" | "suggestKeep"> & {
    readonly openServerMembers?: (spaceId: string) => ReadonlyArray<unknown>;
    readonly assertCanReceive?: (spaceId: string, agentId: string) => void;
    readonly sendFileToServer?: (input: {
      readonly deliveryId?: string;
      readonly sessionId: string;
      readonly path: string;
      readonly to: string;
      readonly description?: string;
    }) => Promise<{ readonly path: string; readonly size?: number }>;
  };
  readonly board: Pick<SpaceBoardService, "read" | "addTask" | "updateTask" | "postNotice" | "withdrawNotice">;
  readonly subscription: () => Pick<SubscriptionService, "replyExternal" | "propose"> | undefined;
  readonly transcript: () => ServiceOf<typeof TOOL_SPACE_TRANSCRIPT_VIEW> | undefined;
  /** In-memory lookup from the roster; the history tool exists only for sessions that belong to an Agent. */
  readonly ownerOf: (sessionId: string) => string | undefined;
  /** 名册里查一个 Agent（拉全局 Agent 进来前看它是不是外部引擎）；没有就不检查。 */
  readonly agentOf?: (agentId: string) => Promise<{ readonly name: string; readonly engine?: string } | null>;
  /** 外部引擎能不能用：可选的 Host 能力，调用时才读。 */
  readonly engineAvailability?: () => EngineAvailabilityService | undefined;
};

export function registerSpaceTools(
  tools: ToolRuntimeContract,
  service: ToolSpaceService,
  ports: SpaceToolPorts,
  getText?: ContextTextGetter,
  routing: { remote?: boolean; visitors?(): { get(name: string): import("@actspace/tool-runtime").ToolExecutor | undefined } | undefined } = {},
) {
  const { spaces, board } = ports;
  const operations = createSpaceOperations(ports, getText);
  const t: T = (name, variables) => resolveText(name, variables, getText);
  const register = (
    name: SpaceToolName,
    properties: Record<string, unknown>,
    required: string[],
    run: (args: Args, context: ToolContext) => Promise<unknown>,
    options: {
      readonly readOnly?: boolean;
      /** 给模型看的和只给界面看的分开：`model` 是模型读到的结果，`detail` 进工具结果详情（卡片从里面读）。 */
      readonly present?: (result: never) => { readonly model: unknown; readonly detail?: ToolBodyResult["detail"] };
    } = {},
  ) =>
    tools.register({
      definition: {
        abiVersion: 2,
        pluginId: TOOL_SPACE_PLUGIN_ID,
        name,
        definitionVersion: 1,
        description: t(name),
        inputSchema: { type: "object", properties, required, additionalProperties: false },
        effects: [],
        modes: ["plan", "agent"],
        concurrency: options.readOnly ? "read-only" : "exclusive",
        sensitiveArgumentPaths: [],
        resultSchemaVersion: 1,
      },
      executor: {
        concurrencySafe: options.readOnly === true,
        execute: async (args, context): Promise<ToolBodyResult> => {
          try {
            const plan = service.planFor(context.sessionId),
              info = spaces.sessionContext(context.sessionId);
            if (plan.visitor && !info && plan.tools.includes(name)) {
              const executor = routing.visitors?.()?.get(name);
              if (executor) return await executor.execute(args, context);
            }
            if (!plan.active || !info) throw new SpaceServiceError("NOT_MEMBER", t("notMemberSession"));
            if (info.archived) throw new SpaceServiceError("ARCHIVED", t("spaceArchived"));
            if (COORDINATOR_ONLY_TOOLS.has(name) && plan.role !== "coordinator")
              throw new SpaceServiceError("BOARD_PERMISSION_DENIED", t("coordinatorOnly", { tool: name }));
            const deliveryId = name === "send_file" && context.callId
              ? createHash("sha256").update(JSON.stringify([context.sessionId, context.agentRunId, context.callId])).digest("hex")
              : undefined;
            const result = await run(args, { deliveryId, sessionId: context.sessionId, spaceId: info.spaceId, info });
            const shown = options.present?.(result as never);
            return {
              status: "completed",
              summary: name,
              modelOutput: [{ type: "text", text: JSON.stringify(shown ? shown.model : result) }],
              ...(shown?.detail ? { detail: shown.detail } : {}),
            };
          } catch (error) {
            return failure(error);
          }
        },
      },
    });

  const memberFields = {
    agentId: { type: "string" }, name: { type: "string" }, description: { type: "string" },
    guidance: { type: "string" }, model: { type: "string" }, reasoning_effort: { type: "string" }, workDir: { type: "string" },
  };
  return [
    register(
      "message_agents",
      MESSAGE_AGENTS_DEFINITION.inputSchema.properties,
      [...MESSAGE_AGENTS_DEFINITION.inputSchema.required],
      (args, context) => operations.run("message_agents", args, context.sessionId),
      {
        // 模型读到的结果不变；消息编号放进结果详情，界面用它和消息流水（`SpaceMessageIndexEntry.id`）对应。
        present: (result: { readonly messageId: string }) => ({
          model: result,
          detail: [{ label: "result", value: { messageId: result.messageId } }],
        }),
      },
    ),
    register(
      "add_member",
      memberFields,
      [],
      async (args, { spaceId }) => {
        const input = memberInput(args, t);
        if ("agentId" in input) {
          // 外部引擎 Agent 在这台电脑上没装或没登录时，拉进来的成员一跑就失败：先拦住，说清楚原因。
          const agent = await ports.agentOf?.(input.agentId);
          const engines = agent?.engine === undefined ? undefined : ports.engineAvailability?.();
          if (agent?.engine !== undefined && engines !== undefined) {
            const status = await engines.availability(agent.engine);
            if (!status.available)
              throw new SpaceServiceError(
                "INVALID_ARGUMENT",
                t("engineUnavailable", { name: agent.name, reason: status.reason ?? "找不到它的命令行工具" }),
              );
          }
        }
        return spaces.addMember(spaceId, input);
      },
    ),
    register("update_member", memberFields, ["agentId"], (args, { spaceId }) =>
      spaces.updateMember(spaceId, string(args.agentId, "agentId", t).trim(), {
        ...memberOptions(args, t),
        ...(args.name !== undefined ? { name: string(args.name, "name", t).trim() } : {}),
        ...(args.description !== undefined ? { description: rawString(args.description, "description", t).trim() } : {}),
        ...(args.guidance !== undefined ? { guidance: string(args.guidance, "guidance", t) } : {}),
      })),
    // 只在协调 Agent 自己的会话里留下这次调用：界面从参数里读正文，这里不投递、不记流水、不叫醒任何人。
    ...(REPORT_TO_USER_ENABLED ? [register("report_to_user", { text: { type: "string" } }, ["text"], async (args) => {
      string(args.text, "text", t);
      return { reported: true };
    })] : []),
    register("suggest_keep", { agentId: { type: "string" } }, ["agentId"], async (args, { spaceId }) => ({
      suggested: await spaces.suggestKeep(spaceId, string(args.agentId, "agentId", t)),
    })),
    register(
      "board_read",
      BOARD_READ_DEFINITION.inputSchema.properties,
      [...BOARD_READ_DEFINITION.inputSchema.required],
      (args, context) => operations.run("board_read", args, context.sessionId),
      { readOnly: true },
    ),
    register(
      "board_update",
      BOARD_UPDATE_DEFINITION.inputSchema.properties,
      [...BOARD_UPDATE_DEFINITION.inputSchema.required],
      (args, context) => operations.run("board_update", args, context.sessionId),
    ),
    register(
      "assign_task",
      { to: { type: "string" }, title: { type: "string" }, detail: { type: "string" } },
      ["to", "title", "detail"],
      async (args, { info, spaceId }) => {
        const member = memberOf(info, string(args.to, "to", t), t);
        spaces.assertCanReceive?.(spaceId, member.agentId);
        const task = await board.addTask(
          spaceId,
          { kind: "coordinator" },
          {
            title: string(args.title, "title", t),
            detail: rawString(args.detail, "detail", t),
            assignee: member.agentId,
          },
        );
        try {
          const receipt = await spaces.deliver({
            kind: "agent",
            spaceId,
            from: { kind: "coordinator" },
            to: [{ kind: "agent", agentId: member.agentId, name: member.name }],
            text: t("taskAssigned", { id: task.id, title: task.title, detail: task.detail }),
            taskId: task.id,
          });
          return { task: taskView(task, info), messageId: receipt.messageId };
        } catch (error) {
          // The task must not stay on the board when the member never heard about it (V1-05 section 4).
          const reason = error instanceof Error ? error.message : String(error);
          try {
            await board.updateTask(spaceId, { kind: "coordinator" }, task.id, {
              status: "cancelled",
              note: t("deliveryCancelNote", { name: member.name, reason }).slice(0, 500),
            });
          } catch (cancelError) {
            const also = cancelError instanceof Error ? cancelError.message : String(cancelError);
            throw new SpaceServiceError(
              "DELIVERY_FAILED",
              t("deliveryCancelFailed", { id: task.id, name: member.name, reason, also }),
              { cause: error },
            );
          }
          throw new SpaceServiceError("DELIVERY_FAILED", t("deliveryCancelled", { name: member.name, reason }), {
            cause: error,
          });
        }
      },
      {
        // 模型读到完整结果；任务编号和负责人名字放进结果详情，对话里的一行「派活 T1 给 Codex：…」从 `result` 读。
        present: (result: { readonly task: { readonly id: string; readonly assignee: { readonly name: string } } }) => ({
          model: result,
          detail: [{ label: "result", value: { taskId: result.task.id, assignee: result.task.assignee.name } }],
        }),
      },
    ),
    register(
      "reply_external",
      { eventId: { type: "string" }, text: { type: "string", minLength: 1 } },
      ["eventId", "text"],
      async (args, { spaceId }) => {
        const subscription = ports.subscription();
        if (!subscription) throw new SpaceServiceError("NOT_FOUND", t("replyUnavailable"));
        return subscription.replyExternal({
          spaceId,
          eventId: string(args.eventId, "eventId", t),
          text: string(args.text, "text", t),
        });
      },
    ),
    register(
      "propose_subscription",
      {
        source: { type: "string" },
        name: { type: "string" },
        filter: { type: "object" },
        replyAllowed: { type: "boolean" },
        reason: { type: "string" },
      },
      ["source", "reason"],
      async (args, { spaceId }) => {
        const subscription = ports.subscription();
        if (!subscription) throw new SpaceServiceError("NOT_FOUND", t("proposeUnavailable"));
        if (
          args.filter !== undefined &&
          (typeof args.filter !== "object" || args.filter === null || Array.isArray(args.filter))
        )
          throw new SpaceServiceError("INVALID_ARGUMENT", t("filterObject"));
        if (args.replyAllowed !== undefined && typeof args.replyAllowed !== "boolean")
          throw new SpaceServiceError("INVALID_ARGUMENT", t("replyAllowedBoolean"));
        const proposal = await subscription.propose(spaceId, {
          source: string(args.source, "source", t),
          reason: string(args.reason, "reason", t),
          ...(args.name === undefined ? {} : { name: string(args.name, "name", t) }),
          ...(args.filter === undefined ? {} : { filter: args.filter as Readonly<Record<string, SpaceJsonValue>> }),
          ...(args.replyAllowed === undefined ? {} : { replyAllowed: args.replyAllowed }),
        });
        return { proposalId: proposal.id, status: proposal.status, source: proposal.source };
      },
    ),
    register(
      "send_file",
      SEND_FILE_TO_SERVER_DEFINITION.inputSchema.properties,
      routing.remote ? ["path"] : [...SEND_FILE_TO_SERVER_DEFINITION.inputSchema.required],
      async (args, { sessionId, spaceId, deliveryId }) => {
        if (!spaces.sendFileToServer || !spaces.openServerMembers?.(spaceId)?.length)
          throw new SpaceServiceError("NOT_FOUND", t("sendFileNoServer"));
        return spaces.sendFileToServer({
          sessionId, ...(deliveryId ? { deliveryId } : {}),
          path: string(args.path, "path", t),
          to: string(args.to, "to", t),
          ...(args.description === undefined ? {} : { description: rawString(args.description, "description", t) }),
        });
      },
      {
        // 模型只读到服务器上的路径；字节数放进结果详情，卡片标题「· 2 KB」从 `result.size` 读。
        present: (result: { readonly path: string; readonly size?: number }) => ({
          model: { path: result.path },
          ...(result.size === undefined ? {} : { detail: [{ label: "result", value: { path: result.path, size: result.size } }] }),
        }),
      },
    ),
    registerHistoryTool(tools, service, ports, t),
  ];
}

/** Shared by tools and the entrance. Work scales with recipients / current board entries, never session history. */
export function createSpaceOperations(ports: { spaces: Pick<SpaceToolPorts["spaces"], "deliver" | "sessionContext">; board: SpaceToolPorts["board"] }, getText?: ContextTextGetter) {
  const { spaces, board } = ports;
  const t: T = (name, variables) => resolveText(name, variables, getText);
  /** The authenticated author of a board write: taken from the session, never from the arguments. */
  const actorOf = ({ info }: ToolContext): BoardActor =>
    info.role === "coordinator" ? { kind: "coordinator" } : { kind: "worker", agentId: info.self.agentId! };

  const handlers: Record<"message_agents" | "board_read" | "board_update", (args: Args, context: ToolContext) => Promise<unknown>> = {
    message_agents: async (args, { info, spaceId }) => {
        if (!Array.isArray(args.to) || !args.to.length)
          throw new SpaceServiceError("INVALID_ARGUMENT", t("recipientsEmpty"));
        const to: SpaceParty[] = args.to.map((value) => party(info, string(value, "to", t), t));
        return spaces.deliver({
          kind: "agent",
          spaceId,
          from:
            info.role === "coordinator"
              ? { kind: "coordinator" }
              : { kind: "agent", agentId: info.self.agentId!, name: info.self.name },
          to,
          text: string(args.text, "text", t),
        });
      },
    board_read: async (args, { info, spaceId }) => {
        const section = args.section === undefined ? "all" : string(args.section, "section", t);
        if (!["tasks", "notices", "all"].includes(section))
          throw new SpaceServiceError("INVALID_ARGUMENT", t("sectionInvalid"));
        const status = args.status === undefined ? undefined : taskStatus(args.status, t);
        const assignee =
          args.assignee === undefined ? undefined : memberOf(info, string(args.assignee, "assignee", t), t).agentId;
        const snapshot = await board.read(spaceId);
        return {
          version: snapshot.version,
          ...(section !== "notices"
            ? {
                tasks: snapshot.tasks
                  .filter(
                    (task) =>
                      (assignee === undefined || task.assignee === assignee) &&
                      (status === undefined || task.status === status),
                  )
                  .map((task) => taskView(task, info)),
              }
            : {}),
          ...(section !== "tasks"
            ? {
                notices: snapshot.notices
                  .filter((notice) => args.includeWithdrawn === true || !notice.withdrawnAt)
                  .map((notice) => noticeView(notice, info)),
              }
            : {}),
        };
      },
    board_update: async (args, context) => {
        const actor = actorOf(context),
          { info, spaceId } = context;
        switch (args.op) {
          case "update_task": {
            const patch: { -readonly [K in keyof BoardTaskPatch]: BoardTaskPatch[K] } = {};
            if (args.status !== undefined) patch.status = taskStatus(args.status, t);
            if (args.note !== undefined) patch.note = rawString(args.note, "note", t);
            if (args.title !== undefined) patch.title = rawString(args.title, "title", t);
            if (args.detail !== undefined) patch.detail = rawString(args.detail, "detail", t);
            // Only the coordinator's reassignment is resolved to a member; a Worker's is passed on so the board explains the refusal.
            if (args.assignee !== undefined)
              patch.assignee =
                actor.kind === "coordinator"
                  ? memberOf(info, string(args.assignee, "assignee", t), t).agentId
                  : rawString(args.assignee, "assignee", t);
            return taskView(await board.updateTask(spaceId, actor, string(args.taskId, "taskId", t), patch), info);
          }
          case "post_notice":
            return noticeView(await board.postNotice(spaceId, actor, string(args.text, "text", t)), info);
          case "withdraw_notice":
            return noticeView(await board.withdrawNotice(spaceId, actor, string(args.noticeId, "noticeId", t)), info);
          default:
            throw new SpaceServiceError("INVALID_ARGUMENT", t("opInvalid"));
        }
      }
  };
  return {
    async run(name: keyof typeof handlers, args: Args, sessionId: string): Promise<unknown> {
      const info = spaces.sessionContext(sessionId);
      if (!info) throw new SpaceServiceError("NOT_MEMBER", t("notMemberSession"));
      if (info.archived) throw new SpaceServiceError("ARCHIVED", t("spaceArchived"));
      return handlers[name](args, { sessionId, spaceId: info.spaceId, info });
    },
  };
}

/**
 * `session_history` reads the caller's own records. The Host transcript service owns the query; this executor only
 * passes the authenticated session id, and refuses a session that belongs to no Agent (the base has no history tool).
 */
function registerHistoryTool(tools: ToolRuntimeContract, service: ToolSpaceService, ports: SpaceToolPorts, t: T) {
  return tools.register({
    definition: { ...AGENT_HISTORY_TOOL, pluginId: TOOL_SPACE_PLUGIN_ID, description: t("session_history") },
    executor: {
      concurrencySafe: true,
      execute: async (args, context): Promise<ToolBodyResult> => {
        try {
          if (
            !service.planFor(context.sessionId).tools.includes(HISTORY_TOOL_NAME) ||
            ports.ownerOf(context.sessionId) === undefined
          )
            throw new SpaceServiceError("NOT_MEMBER", t("historyNotOwned"));
          const transcript = ports.transcript();
          if (!transcript) throw new SpaceServiceError("NOT_FOUND", t("historyUnavailable"));
          return (await createAgentHistoryExecutor(transcript).execute(args, context)) as ToolBodyResult;
        } catch (error) {
          return failure(error);
        }
      },
    },
  });
}

function failure(error: unknown): ToolBodyResult {
  const message = error instanceof Error ? error.message : String(error),
    code = error instanceof SpaceServiceError ? error.code : "SPACE_TOOL_FAILED";
  return {
    status: "failed",
    summary: message,
    modelOutput: [{ type: "text", text: message }],
    failure: { code, message, retryable: false },
  };
}

/** A member by id or unique name. */
function memberOf(info: SpaceSessionContext, name: string, t: T): Member {
  const matches = info.members.filter((m) => m.agentId === name || m.name === name);
  if (matches.length !== 1) throw new SpaceServiceError("NOT_MEMBER", t("recipientUnknown", { name }));
  return matches[0]!;
}
function party(info: SpaceSessionContext, name: string, t: T): SpaceParty {
  if (name === "coordinator" || name === "协调 Agent") return { kind: "coordinator" };
  const member = memberOf(info, name, t);
  return { kind: "agent", agentId: member.agentId, name: member.name };
}
function taskStatus(value: RuntimeJsonValue | undefined, t: T): BoardTaskStatus {
  const status = string(value, "status", t) as BoardTaskStatus;
  if (!BOARD_TASK_STATUSES.includes(status))
    throw new SpaceServiceError("INVALID_ARGUMENT", t("statusInvalid", { statuses: BOARD_TASK_STATUSES.join("、") }));
  return status;
}
function taskView(task: BoardTask, info: SpaceSessionContext) {
  return {
    id: task.id,
    title: task.title,
    detail: task.detail,
    assignee: { id: task.assignee, name: info.members.find((m) => m.agentId === task.assignee)?.name ?? task.assignee },
    status: task.status,
    ...(task.note === undefined ? {} : { note: task.note }),
    createdAt: task.createdAt,
    updatedAt: task.updatedAt,
  };
}
function noticeView(notice: BoardNotice, info: SpaceSessionContext) {
  const author = notice.author;
  return {
    id: notice.id,
    text: notice.text,
    author:
      author.kind === "coordinator"
        ? "coordinator"
        : (info.members.find((m) => m.agentId === author.agentId)?.name ?? author.agentId),
    createdAt: notice.createdAt,
    ...(notice.withdrawnAt === undefined ? {} : { withdrawnAt: notice.withdrawnAt }),
  };
}
/** Models may fill unused fields with blanks. Preserve the formatting of nonblank guidance. */
function memberOptions(args: Args, t: T) {
  const field = (key: string) => args[key] === undefined ? "" : rawString(args[key], key, t).trim();
  const model = field("model"), reasoningEffort = field("reasoning_effort"), workDir = field("workDir");
  return { ...(model ? { model } : {}), ...(reasoningEffort ? { reasoningEffort } : {}), ...(workDir ? { workDir } : {}) };
}

function memberInput(args: Args, t: T): AddMemberInput {
  const field = (key: string) => (args[key] === undefined ? "" : rawString(args[key], key, t));
  const agentId = field("agentId").trim();
  const name = field("name").trim();
  const description = field("description").trim();
  const guidance = field("guidance");
  const options = memberOptions(args, t);
  const hasCreateFields = Boolean(name || description || guidance.trim() || Object.keys(options).length);
  if (Boolean(agentId) === hasCreateFields) throw new SpaceServiceError("INVALID_ARGUMENT", t("addMemberMode"));
  if (agentId) return { addedBy: "coordinator", agentId };
  const create = { ...options, name: string(name, "name", t), description, guidance: string(guidance, "guidance", t) };
  if (!description) throw new SpaceServiceError("INVALID_ARGUMENT", t("descriptionRequired"));
  return { addedBy: "coordinator", create };
}
function string(value: RuntimeJsonValue | undefined, key: string, t: T): string {
  if (typeof value !== "string" || !value.trim())
    throw new SpaceServiceError("INVALID_ARGUMENT", t("argEmpty", { key }));
  return value;
}
/** A string that may be empty (a note or detail). */
function rawString(value: RuntimeJsonValue | undefined, key: string, t: T): string {
  if (typeof value !== "string") throw new SpaceServiceError("INVALID_ARGUMENT", t("argString", { key }));
  return value;
}
