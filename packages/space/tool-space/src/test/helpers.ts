import { vi } from "vitest";
import { ACTSPACE_SERVICE_IDS } from "@actspace/cordis-adapter";
import {
  BOARD_OPEN_TASK_STATUSES,
  BoardPermissionError,
  CONTEXT_TEXTS_SERVICE_ID,
  ROSTER_SERVICE_ID,
  SPACE_BOARD_SERVICE_ID,
  SPACE_SERVICE_ID,
  SUBSCRIPTION_SERVICE_ID,
  SpaceServiceError,
  type BoardActor,
  type BoardChange,
  type BoardNotice,
  type BoardNoticeDigest,
  type BoardSnapshot,
  type AgentRecord,
  type BoardTask,
  type RosterChange,
  type SessionSpaceRef,
  type SpaceBoardService,
  type SpaceSessionContext,
} from "@actspace/shared";
import { ToolRuntime } from "@actspace/tool-runtime";
import { ContextAssembly } from "@actspace/context-assembly";
import { apply } from "../plugin.js";
import { TOOL_SPACE_REMOTE_PORT_ID, TOOL_SPACE_SERVICE, type ToolSpaceService } from "../service-keys.js";
import { TEXTS } from "../texts.js";
import { createSpaceSource, watchRoster } from "../context.js";

export function globalAgent(
  id: string,
  name: string,
  description = "",
  scope: AgentRecord["scope"] = "global",
): AgentRecord {
  return {
    schemaVersion: 1,
    id,
    name,
    description,
    avatar: 0,
    model: null,
    scope,
    origin: "user",
    createdAt: "t",
  } as AgentRecord;
}

/** An in-memory roster with the two members the coordinator's summary uses; `add` emits like the real one and counts `list` calls. */
export function fakeRoster(initial: AgentRecord[] = []) {
  const agents = [...initial],
    listeners = new Set<(change: RosterChange) => void>();
  const calls = { list: 0 };
  return {
    calls,
    add: (agent: AgentRecord) => {
      agents.push(agent);
      for (const listener of listeners) listener({ type: "added", agent });
    },
    remove: (agentId: string) => {
      agents.splice(
        agents.findIndex((agent) => agent.id === agentId),
        1,
      );
      for (const listener of listeners) listener({ type: "removed", agentId });
    },
    get: async (agentId: string) => agents.find((agent) => agent.id === agentId) ?? null,
    list: async (options?: { scope?: "global" | "all" }) => {
      calls.list += 1;
      return agents.filter((agent) => options?.scope === "all" || agent.scope === "global");
    },
    observe: (listener: (change: RosterChange) => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

export type Header = { readonly space?: SessionSpaceRef };

/**
 * A small in-memory board that follows the same rules as the real one (`@actspace/space-board` tests the permission table;
 * tool-space does not depend on that package, because it runs inside a Harness). It counts digest and read calls.
 */
export function fakeBoard() {
  const tasks: BoardTask[] = [],
    notices: BoardNotice[] = [];
  let version = 0,
    noticeVersion = 0,
    digest: BoardNoticeDigest = { version: 0, notices: [], text: "" };
  const calls = { read: 0, digest: 0, rebuilt: 0 };
  const listeners = new Set<(change: BoardChange) => void>();
  const bump = (notice: boolean) => {
    version += 1;
    if (notice) {
      noticeVersion = version;
      calls.rebuilt += 1;
      const active = notices.filter((n) => !n.withdrawnAt).slice(-20);
      digest = { version: noticeVersion, notices: active, text: active.map((n) => n.text).join("\n") };
    }
  };
  const same = (a: BoardActor, b: BoardActor) =>
    a.kind === "coordinator" ? b.kind === "coordinator" : b.kind === "worker" && a.agentId === b.agentId;
  const service: SpaceBoardService = {
    read: vi.fn(async (spaceId: string): Promise<BoardSnapshot> => {
      calls.read += 1;
      return { spaceId, version, tasks: [...tasks], notices: [...notices] };
    }),
    addTask: vi.fn(async (_spaceId, actor, input) => {
      if (actor.kind !== "coordinator")
        throw new BoardPermissionError("add-task", "Only the coordinator can add tasks to the board.");
      const task: BoardTask = {
        id: `T${tasks.length + 1}`,
        ...input,
        status: "assigned",
        createdAt: "t",
        updatedAt: "t",
      };
      tasks.push(task);
      bump(false);
      return task;
    }),
    updateTask: vi.fn(async (_spaceId, actor, taskId, patch) => {
      const index = tasks.findIndex((t) => t.id === taskId);
      if (index < 0) throw new SpaceServiceError("NOT_FOUND", `Board task ${taskId} does not exist.`);
      if (actor.kind === "worker" && tasks[index]!.assignee !== actor.agentId)
        throw new BoardPermissionError("update-task", `Task ${taskId} is assigned to ${tasks[index]!.assignee}.`);
      if (actor.kind === "worker" && (patch.title ?? patch.detail ?? patch.assignee) !== undefined)
        throw new BoardPermissionError("update-task", "A Worker Agent can only change a task's status and note.");
      tasks[index] = { ...tasks[index]!, ...patch, updatedAt: "t2" };
      bump(false);
      return tasks[index]!;
    }),
    postNotice: vi.fn(async (_spaceId, actor, text) => {
      const notice: BoardNotice = { id: `N${notices.length + 1}`, text, author: actor, createdAt: "t" };
      notices.push(notice);
      bump(true);
      return notice;
    }),
    withdrawNotice: vi.fn(async (_spaceId, actor, noticeId) => {
      const index = notices.findIndex((n) => n.id === noticeId);
      if (index < 0) throw new SpaceServiceError("NOT_FOUND", `Board notice ${noticeId} does not exist.`);
      if (actor.kind === "worker" && !same(actor, notices[index]!.author))
        throw new BoardPermissionError("withdraw-notice", `Notice ${noticeId} was posted by someone else.`);
      notices[index] = { ...notices[index]!, withdrawnAt: "t3" };
      bump(true);
      return notices[index]!;
    }),
    query: async () => {
      throw new SpaceServiceError("NOT_IMPLEMENTED", "The fake board has no query.");
    },
    planTasks: async () => {
      throw new SpaceServiceError("NOT_IMPLEMENTED", "The fake board has no planTasks.");
    },
    assignTask: async () => {
      throw new SpaceServiceError("NOT_IMPLEMENTED", "The fake board has no assignTask.");
    },
    openWorkOf: async (_spaceId, agentId) => ({
      tasks: tasks.filter((t) => t.assignee === agentId && BOARD_OPEN_TASK_STATUSES.includes(t.status)),
      groups: [],
    }),
    noticeDigest: () => {
      calls.digest += 1;
      return digest;
    },
    observe: (_spaceId, listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    forget: async () => undefined,
  };
  return { service, tasks, notices, calls };
}

export function setup(
  headers: Record<string, Header> = {},
  options: {
    readonly owners?: Record<string, string>;
    readonly turnOwner?: (sessionId: string) => string | undefined;
    readonly withSubscription?: boolean;
    readonly withTranscript?: boolean;
    readonly members?: SpaceSessionContext["members"];
    readonly roster?: AgentRecord[];
    /** 提供「外部引擎能不能用」这项可选能力；不给就和没有这项能力的 Host 一样。 */
    readonly engineAvailability?: (engine: string) => { available: boolean; reason?: string };
    /** Space 里开着的服务器成员；不给就是没有。 */
    readonly serverMembers?: Array<{ agentId: string; name: string }>;
    /** 服务器的 Host：给了 `tool-space-remote` 的端口，本机成员仍走本机。 */
    readonly serverHost?: boolean;
  } = {},
) {
  const provided = new Map<string, unknown>(),
    registered: unknown[] = [],
    effects: Array<() => unknown> = [];
  const tools = new ToolRuntime(),
    assembly = new ContextAssembly([]);
  const infos: Record<string, SpaceSessionContext> = {};
  for (const [id, header] of Object.entries(headers))
    if (header.space)
      infos[id] = {
        spaceId: header.space.spaceId,
        spaceName: "Build",
        instructions: "Be careful",
        role: header.space.role,
        archived: false,
        self: { ...(header.space.role === "worker" ? { agentId: "agt_worker" } : {}), name: id },
        members: options.members ?? [{ agentId: "agt_worker", name: "Coder", description: "codes", local: true }],
        version: 1,
      };
  const spaces = {
    sessionContext: (id: string) => infos[id],
    syncInstructions: vi.fn(async () => undefined),
    deliver: vi.fn(async (): Promise<{ messageId: string }> => ({ messageId: "sent" })) as ReturnType<typeof vi.fn>,
    updateMember: vi.fn(async () => ({ updated: true })),
    addMember: vi.fn(async () => ({ added: true })),
    suggestKeep: vi.fn(async () => true),
    openServerMembers: vi.fn(() => options.serverMembers ?? []),
    assertCanReceive: vi.fn((_spaceId: string, agentId: string) => {
      if (agentId === "agt_hand") throw new SpaceServiceError("SERVER_IS_HAND", "Hand 现在是手，不收信。要用它的工具，直接调用。");
    }),
    sendFileToServer: vi.fn(async (_input: unknown) => ({ path: "/srv/work/actspace-received/Build/a.md", size: 2048 })),
  };
  const board = fakeBoard();
  const subscription = {
    replyExternal: vi.fn(async (request: { eventId: string }) => ({
      replyId: "rpl_1",
      state: "sent" as const,
      eventId: request.eventId,
    })),
    propose: vi.fn(async (_spaceId: string, input: { source: string }) => ({
      id: "prp_1",
      status: "pending",
      source: input.source,
    })),
  };
  const transcript = { turnOwner: options.turnOwner ?? (() => undefined), queryOwnSessions: vi.fn(async () => ({ items: [] })) };
  const owners = options.owners ?? {};
  const roster = fakeRoster(options.roster);
  const services: Record<string, unknown> = {
    "tools.runtime": tools,
    "context.assembly": assembly,
    [CONTEXT_TEXTS_SERVICE_ID]: {
      get: (id: string, variables: Record<string, unknown> = {}) => {
        const entry = TEXTS.find((t) => t.id === id);
        if (!entry) throw new Error(`Unknown text ${id}`);
        return entry.text.replace(/\{\{(\w+)\}\}/g, (_, key: string) => String(variables[key]));
      },
      register: (entry: unknown) => {
        registered.push(entry);
        return () => undefined;
      },
    },
    [ACTSPACE_SERVICE_IDS.sessionRuntime]: {
      getOpen: (id: string) => (headers[id] === undefined ? undefined : { header: headers[id] }),
    },
    [SPACE_SERVICE_ID]: spaces,
    [SPACE_BOARD_SERVICE_ID]: board.service,
    [ROSTER_SERVICE_ID]: { ownerOf: (id: string) => owners[id], get: roster.get, list: roster.list, observe: roster.observe },
    ...(options.engineAvailability
      ? { "external-engine.availability": { availability: async (engine: string) => options.engineAvailability!(engine) } }
      : {}),
    ...(options.serverHost ? { [TOOL_SPACE_REMOTE_PORT_ID]: {} } : {}),
    ...(options.withSubscription ? { [SUBSCRIPTION_SERVICE_ID]: subscription } : {}),
    ...(options.withTranscript ? { "session.transcript": transcript } : {}),
  };
  const ctx = {
    get: (id: string) => provided.get(id) ?? services[id],
    provide: (id: string, value: unknown) => {
      provided.set(id, value);
    },
    effect: (factory: () => unknown) => {
      const cleanup = factory();
      if (typeof cleanup === "function") effects.push(cleanup as () => unknown);
    },
  };
  apply(ctx as never);
  const service = provided.get(TOOL_SPACE_SERVICE.id) as ToolSpaceService;
  const source = createSpaceSource(service, spaces, board.service, watchRoster(roster));
  return {
    service,
    source,
    tools,
    registered,
    infos,
    spaces,
    board,
    roster,
    subscription,
    transcript,
    assembly,
    owners,
    call: (name: string, args: Record<string, unknown>, sessionId: string) =>
      tools.registry.capture(name).executor.execute(args as never, { sessionId } as never) as unknown as Promise<{
        status: string;
        modelOutput?: Array<{ text: string }>;
        failure?: { code: string; message: string };
      }>,
    dispose: async () => {
      for (const remove of effects.reverse()) await remove();
    },
    render: async (id: string) => {
      const writes: unknown[] = [];
      await source.get(
        {
          request: { sessionId: id },
          content: { tools: tools.registry.listDefinitions() },
        } as never,
        (content) => writes.push(content),
      );
      return writes as Array<{
        tools?: Array<{ name: string }>;
        system?: unknown;
        supplements?: Array<{ id: string; text: string }>;
      }>;
    },
  };
}
export const headers = {
  plain: {},
  lead: { space: { spaceId: "spc_a", role: "coordinator" as const } },
  member: { space: { spaceId: "spc_a", role: "worker" as const } },
};
export const output = (result: { modelOutput?: Array<{ text: string }> }) => JSON.parse(result.modelOutput![0]!.text);
