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
import { COORDINATOR_ONLY_TOOLS, HISTORY_TOOL_NAME } from "./gate.js";
import type { TOOL_SPACE_TRANSCRIPT_VIEW, ToolSpaceService } from "./service-keys.js";
import { TOOL_SPACE_PLUGIN_ID } from "./manifest.js";
import { resolveText } from "./texts.js";

type Args = Readonly<Record<string, RuntimeJsonValue>>;
type SpaceToolName =
  | "message_agents"
  | "add_member"
  | "suggest_keep"
  | "board_read"
  | "board_update"
  | "assign_task"
  | "reply_external"
  | "propose_subscription";
type Member = SpaceSessionContext["members"][number];
type ToolContext = { readonly sessionId: string; readonly spaceId: string; readonly info: SpaceSessionContext };

/** What the tools reach. Optional capabilities are read when called, so a Host without them still loads the plugin. */
export type SpaceToolPorts = {
  readonly spaces: Pick<SpaceService, "deliver" | "sessionContext" | "addMember" | "suggestKeep">;
  readonly board: Pick<SpaceBoardService, "read" | "addTask" | "updateTask" | "postNotice" | "withdrawNotice">;
  readonly subscription: () => Pick<SubscriptionService, "replyExternal" | "propose"> | undefined;
  readonly transcript: () => ServiceOf<typeof TOOL_SPACE_TRANSCRIPT_VIEW> | undefined;
  /** In-memory lookup from the roster; the history tool exists only for sessions that belong to an Agent. */
  readonly ownerOf: (sessionId: string) => string | undefined;
};

export function registerSpaceTools(
  tools: ToolRuntimeContract,
  service: ToolSpaceService,
  ports: SpaceToolPorts,
  getText?: ContextTextGetter,
) {
  const { spaces, board } = ports;
  const register = (
    name: SpaceToolName,
    properties: Record<string, unknown>,
    required: string[],
    run: (args: Args, context: ToolContext) => Promise<unknown>,
    options: { readonly readOnly?: boolean } = {},
  ) =>
    tools.register({
      definition: {
        abiVersion: 2,
        pluginId: TOOL_SPACE_PLUGIN_ID,
        name,
        definitionVersion: 1,
        description: resolveText(name, {}, getText),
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
            if (!plan.active || !info)
              throw new SpaceServiceError("NOT_MEMBER", "This session is not a current Space member.");
            if (info.archived)
              throw new SpaceServiceError("ARCHIVED", "This Space is archived; restore it before using Space tools.");
            if (COORDINATOR_ONLY_TOOLS.has(name) && plan.role !== "coordinator")
              throw new SpaceServiceError(
                "BOARD_PERMISSION_DENIED",
                `Only the coordinator can use ${name}; Worker Agents cannot. Message the coordinator with message_agents if this needs doing.`,
              );
            const result = await run(args, { sessionId: context.sessionId, spaceId: info.spaceId, info });
            return {
              status: "completed",
              summary: name,
              modelOutput: [{ type: "text", text: JSON.stringify(result) }],
            };
          } catch (error) {
            return failure(error);
          }
        },
      },
    });

  /** The authenticated author of a board write: taken from the session, never from the arguments. */
  const actorOf = ({ info }: ToolContext): BoardActor =>
    info.role === "coordinator" ? { kind: "coordinator" } : { kind: "worker", agentId: info.self.agentId! };

  return [
    register(
      "message_agents",
      { to: { type: "array", minItems: 1, items: { type: "string" } }, text: { type: "string", minLength: 1 } },
      ["to", "text"],
      async (args, { info, spaceId }) => {
        if (!Array.isArray(args.to) || !args.to.length)
          throw new SpaceServiceError("INVALID_ARGUMENT", "to must contain at least one recipient.");
        const to: SpaceParty[] = args.to.map((value) => party(info, string(value, "to")));
        return spaces.deliver({
          kind: "agent",
          spaceId,
          from:
            info.role === "coordinator"
              ? { kind: "coordinator" }
              : { kind: "agent", agentId: info.self.agentId!, name: info.self.name },
          to,
          text: string(args.text, "text"),
        });
      },
    ),
    register(
      "add_member",
      {
        agentId: { type: "string" },
        name: { type: "string" },
        description: { type: "string" },
        guidance: { type: "string" },
      },
      [],
      async (args, { spaceId }) => {
        if ((args.agentId !== undefined) === (args.name !== undefined))
          throw new SpaceServiceError(
            "INVALID_ARGUMENT",
            "Provide agentId or name + guidance, choosing exactly one mode.",
          );
        const input: AddMemberInput =
          args.agentId !== undefined
            ? { addedBy: "coordinator", agentId: string(args.agentId, "agentId") }
            : {
                addedBy: "coordinator",
                create: {
                  name: string(args.name, "name"),
                  description: args.description === undefined ? "" : string(args.description, "description"),
                  guidance: string(args.guidance, "guidance"),
                },
              };
        return spaces.addMember(spaceId, input);
      },
    ),
    register("suggest_keep", { agentId: { type: "string" } }, ["agentId"], async (args, { spaceId }) => ({
      suggested: await spaces.suggestKeep(spaceId, string(args.agentId, "agentId")),
    })),
    register(
      "board_read",
      {
        section: { type: "string", enum: ["tasks", "notices", "all"] },
        assignee: { type: "string" },
        status: { type: "string", enum: [...BOARD_TASK_STATUSES] },
        includeWithdrawn: { type: "boolean" },
      },
      [],
      async (args, { info, spaceId }) => {
        const section = args.section === undefined ? "all" : string(args.section, "section");
        if (!["tasks", "notices", "all"].includes(section))
          throw new SpaceServiceError("INVALID_ARGUMENT", "section must be tasks, notices or all.");
        const status = args.status === undefined ? undefined : taskStatus(args.status);
        const assignee =
          args.assignee === undefined ? undefined : memberOf(info, string(args.assignee, "assignee")).agentId;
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
      { readOnly: true },
    ),
    register(
      "board_update",
      {
        op: { type: "string", enum: ["update_task", "post_notice", "withdraw_notice"] },
        taskId: { type: "string" },
        status: { type: "string", enum: [...BOARD_TASK_STATUSES] },
        note: { type: "string" },
        title: { type: "string" },
        detail: { type: "string" },
        assignee: { type: "string" },
        text: { type: "string" },
        noticeId: { type: "string" },
      },
      ["op"],
      async (args, context) => {
        const actor = actorOf(context),
          { info, spaceId } = context;
        switch (args.op) {
          case "update_task": {
            const patch: { -readonly [K in keyof BoardTaskPatch]: BoardTaskPatch[K] } = {};
            if (args.status !== undefined) patch.status = taskStatus(args.status);
            if (args.note !== undefined) patch.note = rawString(args.note, "note");
            if (args.title !== undefined) patch.title = rawString(args.title, "title");
            if (args.detail !== undefined) patch.detail = rawString(args.detail, "detail");
            // Only the coordinator's reassignment is resolved to a member; a Worker's is passed on so the board explains the refusal.
            if (args.assignee !== undefined)
              patch.assignee =
                actor.kind === "coordinator"
                  ? memberOf(info, string(args.assignee, "assignee")).agentId
                  : rawString(args.assignee, "assignee");
            return taskView(await board.updateTask(spaceId, actor, string(args.taskId, "taskId"), patch), info);
          }
          case "post_notice":
            return noticeView(await board.postNotice(spaceId, actor, string(args.text, "text")), info);
          case "withdraw_notice":
            return noticeView(await board.withdrawNotice(spaceId, actor, string(args.noticeId, "noticeId")), info);
          default:
            throw new SpaceServiceError("INVALID_ARGUMENT", "op must be update_task, post_notice or withdraw_notice.");
        }
      },
    ),
    register(
      "assign_task",
      { to: { type: "string" }, title: { type: "string" }, detail: { type: "string" } },
      ["to", "title", "detail"],
      async (args, { info, spaceId }) => {
        const member = memberOf(info, string(args.to, "to"));
        const task = await board.addTask(
          spaceId,
          { kind: "coordinator" },
          {
            title: string(args.title, "title"),
            detail: rawString(args.detail, "detail"),
            assignee: member.agentId,
          },
        );
        try {
          const receipt = await spaces.deliver({
            kind: "agent",
            spaceId,
            from: { kind: "coordinator" },
            to: [{ kind: "agent", agentId: member.agentId, name: member.name }],
            text: resolveText("taskAssigned", { id: task.id, title: task.title, detail: task.detail }, getText),
          });
          return { task: taskView(task, info), messageId: receipt.messageId };
        } catch (error) {
          // The task must not stay on the board when the member never heard about it (V1-05 section 4).
          const reason = error instanceof Error ? error.message : String(error);
          try {
            await board.updateTask(spaceId, { kind: "coordinator" }, task.id, {
              status: "cancelled",
              note: `Message to ${member.name} was not delivered: ${reason}`.slice(0, 500),
            });
          } catch (cancelError) {
            const also = cancelError instanceof Error ? cancelError.message : String(cancelError);
            throw new SpaceServiceError(
              "DELIVERY_FAILED",
              `Task ${task.id} was recorded but ${member.name} did not receive it (${reason}), and cancelling it failed too (${also}). Cancel ${task.id} with board_update.`,
              { cause: error },
            );
          }
          throw new SpaceServiceError(
            "DELIVERY_FAILED",
            `The task was cancelled because ${member.name} did not receive it: ${reason}`,
            { cause: error },
          );
        }
      },
    ),
    register(
      "reply_external",
      { eventId: { type: "string" }, text: { type: "string", minLength: 1 } },
      ["eventId", "text"],
      async (args, { spaceId }) => {
        const subscription = ports.subscription();
        if (!subscription)
          throw new SpaceServiceError(
            "NOT_FOUND",
            "The subscription module is not available in this app, so external events cannot be replied to.",
          );
        return subscription.replyExternal({
          spaceId,
          eventId: string(args.eventId, "eventId"),
          text: string(args.text, "text"),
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
        if (!subscription)
          throw new SpaceServiceError(
            "NOT_FOUND",
            "The subscription module is not available in this app, so a subscription cannot be proposed.",
          );
        if (
          args.filter !== undefined &&
          (typeof args.filter !== "object" || args.filter === null || Array.isArray(args.filter))
        )
          throw new SpaceServiceError("INVALID_ARGUMENT", "filter must be an object.");
        if (args.replyAllowed !== undefined && typeof args.replyAllowed !== "boolean")
          throw new SpaceServiceError("INVALID_ARGUMENT", "replyAllowed must be true or false.");
        const proposal = await subscription.propose(spaceId, {
          source: string(args.source, "source"),
          reason: string(args.reason, "reason"),
          ...(args.name === undefined ? {} : { name: string(args.name, "name") }),
          ...(args.filter === undefined ? {} : { filter: args.filter as Readonly<Record<string, SpaceJsonValue>> }),
          ...(args.replyAllowed === undefined ? {} : { replyAllowed: args.replyAllowed }),
        });
        return { proposalId: proposal.id, status: proposal.status, source: proposal.source };
      },
    ),
    registerHistoryTool(tools, service, ports),
  ];
}

/**
 * `session_history` reads the caller's own records. The Host transcript service owns the query; this executor only
 * passes the authenticated session id, and refuses a session that belongs to no Agent (the base has no history tool).
 */
function registerHistoryTool(tools: ToolRuntimeContract, service: ToolSpaceService, ports: SpaceToolPorts) {
  return tools.register({
    definition: { ...AGENT_HISTORY_TOOL, pluginId: TOOL_SPACE_PLUGIN_ID },
    executor: {
      concurrencySafe: true,
      execute: async (args, context): Promise<ToolBodyResult> => {
        try {
          if (
            !service.planFor(context.sessionId).tools.includes(HISTORY_TOOL_NAME) ||
            ports.ownerOf(context.sessionId) === undefined
          )
            throw new SpaceServiceError(
              "NOT_MEMBER",
              "session_history is only available to sessions that belong to an Agent.",
            );
          const transcript = ports.transcript();
          if (!transcript)
            throw new SpaceServiceError(
              "NOT_FOUND",
              "The session record service is not available, so history cannot be read.",
            );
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
function memberOf(info: SpaceSessionContext, name: string): Member {
  const matches = info.members.filter((m) => m.agentId === name || m.name === name);
  if (matches.length !== 1)
    throw new SpaceServiceError("NOT_MEMBER", `Recipient '${name}' is missing or ambiguous; use the member id.`);
  return matches[0]!;
}
function party(info: SpaceSessionContext, name: string): SpaceParty {
  if (name === "coordinator" || name === "协调 Agent") return { kind: "coordinator" };
  const member = memberOf(info, name);
  return { kind: "agent", agentId: member.agentId, name: member.name };
}
function taskStatus(value: RuntimeJsonValue | undefined): BoardTaskStatus {
  const status = string(value, "status") as BoardTaskStatus;
  if (!BOARD_TASK_STATUSES.includes(status))
    throw new SpaceServiceError("INVALID_ARGUMENT", `status must be one of ${BOARD_TASK_STATUSES.join(", ")}.`);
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
function string(value: RuntimeJsonValue | undefined, key: string): string {
  if (typeof value !== "string" || !value.trim())
    throw new SpaceServiceError("INVALID_ARGUMENT", `${key} must be a non-empty string.`);
  return value;
}
/** A string that may be empty (a note or detail). */
function rawString(value: RuntimeJsonValue | undefined, key: string): string {
  if (typeof value !== "string") throw new SpaceServiceError("INVALID_ARGUMENT", `${key} must be a string.`);
  return value;
}
