import { createHash } from "node:crypto";
import {
  BOARD_TASK_STATUSES,
  SpaceServiceError,
  type AddMemberInput,
  type BoardActor,
  type BoardNotice,
  type BoardPlanNode,
  type BoardTask,
  type BoardTaskPatch,
  type BoardTaskRef,
  type BoardTaskStatus,
  type BoardTaskView,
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
  BOARD_PLAN_SCHEMA,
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
  | "board_plan"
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
  readonly board: Pick<
    SpaceBoardService,
    "query" | "notices" | "openWorkOf" | "addTask" | "planTasks" | "assignTask" | "updateTask" | "postNotice" | "withdrawNotice"
  >;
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
      "board_plan",
      BOARD_PLAN_SCHEMA.properties,
      [...BOARD_PLAN_SCHEMA.required],
      async (args, { spaceId }) => {
        if (!Array.isArray(args.tasks)) throw new SpaceServiceError("INVALID_ARGUMENT", t("planTasksArray"));
        const parent = blank(args.parent) ? undefined : string(args.parent, "parent", t).trim();
        // 每条任务的形状由看板检查，错了它会说清楚是哪里不对。
        return board.planTasks(
          spaceId,
          { kind: "coordinator" },
          { ...(parent === undefined ? {} : { parent }), tasks: args.tasks as unknown as readonly BoardPlanNode[] },
        );
      },
      {
        // 模型读到带编号的整棵结构；对话里的一行「计划了 7 条任务」从条数读。
        present: (result: { readonly count: number; readonly parent?: string }) => ({
          model: result,
          detail: [
            { label: "result", value: { count: result.count, ...(result.parent === undefined ? {} : { parent: result.parent }) } },
          ],
        }),
      },
    ),
    register(
      "assign_task",
      {
        to: { type: "string" },
        taskId: { type: "string" },
        title: { type: "string" },
        detail: { type: "string" },
        parent: { type: "string" },
      },
      ["to"],
      async (args, { info, spaceId }) => {
        const member = memberOf(info, string(args.to, "to", t), t);
        const existing = !blank(args.taskId);
        if (existing ? !blank(args.title) || !blank(args.detail) || !blank(args.parent) : blank(args.title))
          throw new SpaceServiceError("INVALID_ARGUMENT", t("assignMode"));
        spaces.assertCanReceive?.(spaceId, member.agentId);
        const coordinator: BoardActor = { kind: "coordinator" };
        const assigned = existing
          ? await board.assignTask(spaceId, coordinator, string(args.taskId, "taskId", t).trim(), member.agentId)
          : {
              previous: undefined,
              task: await board.addTask(spaceId, coordinator, {
                title: string(args.title, "title", t),
                detail: rawString(args.detail, "detail", t),
                assignee: member.agentId,
                ...(blank(args.parent) ? {} : { parent: string(args.parent, "parent", t).trim() }),
              }),
            };
        const { task, previous } = assigned;
        try {
          const view = (await board.query(spaceId, { kind: "task", taskId: task.id })).tasks[0]!;
          const receipt = await spaces.deliver({
            kind: "agent",
            spaceId,
            from: { kind: "coordinator" },
            to: [{ kind: "agent", agentId: member.agentId, name: member.name }],
            text: t("taskAssigned", {
              id: task.id,
              title: task.title,
              path: view.path?.length ? t("taskPath", { path: pathText(view.path) }) : "",
              detail: task.detail,
            }),
            taskId: task.id,
          });
          return { task: taskView(view, info), messageId: receipt.messageId };
        } catch (error) {
          // The board must not say a member has a task it never heard about (V1-05 section 4):
          // a new task is cancelled, an existing one goes back to how it was before this call.
          const reason = error instanceof Error ? error.message : String(error);
          const fail = (name: "deliveryCancelFailed" | "deliveryRevertFailed", undoError: unknown) =>
            new SpaceServiceError(
              "DELIVERY_FAILED",
              t(name, {
                id: task.id,
                name: member.name,
                reason,
                also: undoError instanceof Error ? undoError.message : String(undoError),
              }),
              { cause: error },
            );
          if (!previous) {
            try {
              await board.updateTask(spaceId, coordinator, task.id, {
                status: "cancelled",
                note: t("deliveryCancelNote", { name: member.name, reason }).slice(0, 500),
              });
            } catch (cancelError) {
              throw fail("deliveryCancelFailed", cancelError);
            }
            throw new SpaceServiceError("DELIVERY_FAILED", t("deliveryCancelled", { name: member.name, reason }), {
              cause: error,
            });
          }
          try {
            if (previous !== task)
              await board.updateTask(
                spaceId,
                coordinator,
                task.id,
                previous.assignee === undefined
                  ? { status: "planned" }
                  : { assignee: previous.assignee, status: previous.status },
              );
          } catch (revertError) {
            throw fail("deliveryRevertFailed", revertError);
          }
          throw new SpaceServiceError(
            "DELIVERY_FAILED",
            t("deliveryReverted", { name: member.name, id: task.id, reason }),
            { cause: error },
          );
        }
      },
      {
        // 模型读到完整结果；任务编号、标题和负责人名字放进结果详情，对话里的一行「派活 T1 给 Codex：…」从 `result` 读。
        present: (result: {
          readonly task: { readonly id: string; readonly title: string; readonly assignee?: { readonly name: string } };
        }) => ({
          model: result,
          detail: [
            {
              label: "result",
              value: { taskId: result.task.id, title: result.task.title, assignee: result.task.assignee?.name ?? "" },
            },
          ],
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
    board_read: async (args, context) => {
        const { info, spaceId } = context;
        const status = args.status === undefined ? undefined : taskStatus(args.status, t);
        const assignee =
          args.assignee === undefined ? undefined : memberOf(info, string(args.assignee, "assignee", t), t).agentId;
        const taskId = blank(args.taskId) ? undefined : string(args.taskId, "taskId", t).trim();
        const under = blank(args.under) ? undefined : string(args.under, "under", t).trim();
        const search = status !== undefined || assignee !== undefined;
        if (Number(taskId !== undefined) + Number(under !== undefined) + Number(search) > 1)
          throw new SpaceServiceError("INVALID_ARGUMENT", t("boardReadMode"));
        const whole = taskId === undefined && under === undefined && !search;
        // 不指定 section 时：不带参数的读法给任务和通知，指定了读哪一块任务的只给任务。
        const section = args.section === undefined ? (whole ? "all" : "tasks") : string(args.section, "section", t);
        if (!["tasks", "notices", "all"].includes(section))
          throw new SpaceServiceError("INVALID_ARGUMENT", t("sectionInvalid"));
        const page = {
          ...(args.limit === undefined ? {} : { limit: integer(args.limit, "limit", t) }),
          ...(blank(args.cursor) ? {} : { cursor: string(args.cursor, "cursor", t) }),
        };
        const result: Record<string, unknown> = {};
        if (section !== "notices") {
          const depth = args.depth === undefined ? 1 : integer(args.depth, "depth", t);
          const listed = await board.query(
            spaceId,
            search
              ? { kind: "search", ...(status ? { status } : {}), ...(assignee ? { assignee } : {}), ...page }
              : { kind: "children", ...((taskId ?? under) === undefined ? {} : { under: taskId ?? under }), depth: taskId ? 1 : depth, ...page },
          );
          result.version = listed.version;
          result.summary = listed.summary;
          if (taskId !== undefined)
            result.task = taskView((await board.query(spaceId, { kind: "task", taskId })).tasks[0]!, info);
          result.tasks = listed.tasks.map((view) => taskRow(view, info, depth > 1));
          if (listed.nextCursor !== undefined) result.nextCursor = listed.nextCursor;
          if (whole && info.role === "worker" && info.self.agentId !== undefined) {
            // 走按成员建的索引，不把整块看板过一遍。
            const mine = await board.openWorkOf(spaceId, info.self.agentId);
            result.mine = await Promise.all(
              mine.tasks.map(async (task) =>
                taskRow((await board.query(spaceId, { kind: "task", taskId: task.id })).tasks[0]!, info, false),
              ),
            );
          }
        }
        if (section !== "tasks") {
          const notices = await board.notices(spaceId);
          if (result.version === undefined) result.version = (await board.query(spaceId, { kind: "children", limit: 1 })).version;
          result.notices = notices
            .filter((notice) => args.includeWithdrawn === true || !notice.withdrawnAt)
            .map((notice) => noticeView(notice, info));
        }
        return result;
      },
    board_update: async (args, context) => {
        const actor = actorOf(context),
          { info, spaceId } = context;
        switch (args.op) {
          case "update_task": {
            const patch: { -readonly [K in keyof BoardTaskPatch]: BoardTaskPatch[K] } = {};
            // 改派要让新的人收到任务消息，所以协调 Agent 只能走 assign_task。成员填了的话原样交给看板，由它说明成员能改什么。
            if (args.assignee !== undefined) {
              if (actor.kind === "coordinator") throw new SpaceServiceError("INVALID_ARGUMENT", t("assigneeMoved"));
              patch.assignee = rawString(args.assignee, "assignee", t);
            }
            if (args.status !== undefined) patch.status = taskStatus(args.status, t);
            if (args.note !== undefined) patch.note = rawString(args.note, "note", t);
            if (args.title !== undefined) patch.title = rawString(args.title, "title", t);
            if (args.detail !== undefined) patch.detail = rawString(args.detail, "detail", t);
            // 空字符串是挪到第一层。
            if (args.parent !== undefined) patch.parent = rawString(args.parent, "parent", t).trim() || null;
            const updated = await board.updateTask(spaceId, actor, string(args.taskId, "taskId", t), patch);
            return taskView((await board.query(spaceId, { kind: "task", taskId: updated.id })).tasks[0]!, info);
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
const memberRef = (agentId: string, info: SpaceSessionContext) => ({
  id: agentId,
  name: info.members.find((m) => m.agentId === agentId)?.name ?? agentId,
});
/** 各级上级写成一行：`T1 登录改造 › T4 后端`。 */
const pathText = (path: readonly BoardTaskRef[]): string => path.map((ref) => `${ref.id} ${ref.title}`).join(" › ");
/** 分组才有：做完、总数、卡住。 */
const progressOf = (view: BoardTaskView) =>
  view.rollup ? { progress: { done: view.rollup.done, total: view.rollup.total, blocked: view.rollup.blocked } } : {};

/** 一条任务的全部内容。`status` 是显示用的状态：分组的是从子任务算的。 */
function taskView(view: BoardTaskView, info: SpaceSessionContext) {
  const task: BoardTask = view.task;
  return {
    id: task.id,
    title: task.title,
    detail: task.detail,
    ...(task.assignee === undefined ? {} : { assignee: memberRef(task.assignee, info) }),
    status: view.status,
    ...(task.note === undefined ? {} : { note: task.note }),
    ...(view.path?.length ? { path: pathText(view.path) } : {}),
    ...progressOf(view),
    ...(view.children > 0 ? { children: view.children } : {}),
    createdAt: task.createdAt,
    updatedAt: task.updatedAt,
  };
}
/** 列表里的一条：不带具体要求和时间。`parent` 只在一次读了几层时带，用来认出谁在谁下面。 */
function taskRow(view: BoardTaskView, info: SpaceSessionContext, withParent: boolean) {
  const task = view.task;
  return {
    id: task.id,
    title: task.title,
    status: view.status,
    ...(task.assignee === undefined ? {} : { assignee: memberRef(task.assignee, info) }),
    ...(task.note === undefined ? {} : { note: task.note }),
    ...(withParent && task.parent !== undefined ? { parent: task.parent } : {}),
    ...(view.path?.length ? { path: pathText(view.path) } : {}),
    ...progressOf(view),
    ...(view.children > 0 ? { children: view.children } : {}),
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
/** 没填，或者只填了空白（模型有时会把用不到的字段填成空字符串）。 */
const blank = (value: RuntimeJsonValue | undefined): boolean =>
  value === undefined || value === null || (typeof value === "string" && !value.trim());
function integer(value: RuntimeJsonValue | undefined, key: string, t: T): number {
  // 命令行传进来的是字符串。
  const number = typeof value === "string" && /^\d+$/.test(value.trim()) ? Number(value) : value;
  if (typeof number !== "number" || !Number.isInteger(number))
    throw new SpaceServiceError("INVALID_ARGUMENT", t("argInteger", { key }));
  return number;
}
/** A string that may be empty (a note or detail). */
function rawString(value: RuntimeJsonValue | undefined, key: string, t: T): string {
  if (typeof value !== "string") throw new SpaceServiceError("INVALID_ARGUMENT", t("argString", { key }));
  return value;
}
