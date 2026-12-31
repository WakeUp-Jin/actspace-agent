import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, vi } from "vitest";
import { AgentRoster } from "@actspace/roster";
import { createBoardSkeleton } from "@actspace/space-board";
import type { SessionHandle } from "@actspace/session-persistence";
import { createCoreCodecRegistry, defaultSessionProvenance, SessionEventValidator, type SessionEventCandidateV1 } from "@actspace/session-journal";
import type { SessionOwnershipInput } from "@actspace/shared";
import { coreEvent, type RuntimeJsonValue } from "@actspace/shared/runtime-v2";
import { SpaceManager, type SpaceOptions } from "../service.js";
import type { SpaceRuntimePort } from "../ports.js";
import { MainAgentInbox } from "@actspace/agent";

const cleanup: Array<() => Promise<void>> = [];
// Executors keep SQLite handles inside the fixture. Close them before deleting its root.
export function onFixtureClose(close: () => Promise<void>): void { cleanup.push(close); }
afterEach(async () => {
  vi.useRealTimers();
  for (const close of cleanup.splice(0).reverse()) await close();
});
export function fakeSession(id: string, ownership: SessionOwnershipInput = {}, cwd?: string) {
  const reads = { events: 0, full: 0 };
  const events: Array<{ type: string; data: unknown; seq: number; at: string; time: string }> = [];
  const projections = new Map<symbol, { through: number; value: unknown }>();
  const inboxKey = Symbol("fixture-inbox");
  const session = {
    header: { sessionId: id, space: ownership.space, cwd },
    ownerAgentId: ownership.agentId,
    get lastSeq() {
      return events.length;
    },
    get durableSeq() {
      return events.length;
    },
    journal: {
      claimableInboxMessageIds(target: "next-step" | "next-turn"): readonly string[] {
        // The fixture numbers events from one. Rebase both sequence and citations for the real validator.
        const validator = this.project(inboxKey, () => new SessionEventValidator(createCoreCodecRegistry()),
          (state, event: SessionEventCandidateV1 & { seq: number; time: string }) => {
            const provenance = event.provenance ?? defaultSessionProvenance();
            state.append([{ ...event, recordKind: "event", criticality: "required", seq: event.seq - 1,
              provenance: { ...provenance, sourceEventSeqs: provenance.sourceEventSeqs.map(seq => seq - 1) } }]);
            return state;
          });
        return validator.claimableInboxMessageIds(target);
      },
      readEvents: () => {
        reads.full += events.length;
        return events;
      },
      eventsAfter: (seq: number) => {
        const after = events.slice(seq);
        reads.events += after.length;
        return after;
      },
      project: <T>(key: symbol, initial: () => T, reduce: (state: T, event: never) => T): T => {
        const entry = projections.get(key) ?? { through: 0, value: initial() };
        for (const event of events.slice(entry.through)) {
          reads.events++;
          entry.value = reduce(entry.value as T, event as never);
        }
        entry.through = events.length;
        projections.set(key, entry);
        return entry.value as T;
      },
    },
    append: vi.fn(async (candidate: { type: string; data: unknown }) => {
      const now = new Date().toISOString();
      const event = { ...candidate, seq: events.length + 1, at: now, time: now };
      events.push(event);
      return event;
    }),
    appendMany: async (candidates: Array<{ type: string; data: unknown }>) => {
      const accepted = [];
      for (const candidate of candidates) accepted.push(await session.append(candidate));
      return accepted;
    },
    flush: vi.fn(async () => {}),
  };
  return { session: session as unknown as SessionHandle, events, reads, raw: session };
}
export async function fixture(options: Partial<Pick<SpaceOptions, "models" | "subscriptions" | "worktrees" | "onNote" | "board" | "defaultWorkDir" | "connections">> = {}) {
  const root = await mkdtemp(join(tmpdir(), "space-e-"));
  cleanup.push(() => rm(root, { force: true, recursive: true }));
  // Like the roster plugin: promote asks the live Space service about the Agent's Space.
  let live: SpaceManager | undefined;
  const roster = new AgentRoster({ dataRoot: root, getSpace: async (id) => (await live?.get(id))?.space ?? null });
  cleanup.push(() => roster.dispose());
  const handles = new Map<string, ReturnType<typeof fakeSession>>(),
    cold = new Set<string>(),
    opened: string[] = [],
    models = new Map<string, unknown>(),
    holds = new Set<string>(),
    archived = new Set<string>(),
    runs = new Map<string, number>(),
    running = new Set<string>(),
    // Permission mode per session as the fake runtime last switched it; `failPermission` makes the switch throw.
    modes = new Map<string, string>(),
    failPermission = new Set<string>();
  const runtime: SpaceRuntimePort = {
    create: vi.fn(async (cwd, ownership, _worktree) => {
      const id = randomUUID();
      handles.set(id, fakeSession(id, ownership, cwd));
      return id;
    }),
    open: vi.fn(async (id) => {
      if (cold.delete(id)) opened.push(id);
      return handles.get(id)!.session;
    }),
    clearModelOverride: vi.fn(async () => undefined),
    prepare: vi.fn((session, model) => {
      models.set(session.header.sessionId, model);
    }),
    wakeSession: vi.fn(async (id, options) => {
      const session = await runtime.open(id);
      await options.prepare?.(session);
      if (!holds.has(id) && !running.has(id)) runs.set(id, (runs.get(id) ?? 0) + 1);
    }),
    wakePendingSessions: vi.fn(async (ids, options) => {
      for (const id of ids)
        if (new MainAgentInbox(await runtime.open(id)).hasPendingNotifications())
          await runtime.wakeSession(id, options);
    }),
    hold: vi.fn((id) => {
      holds.add(id);
      return () => {
        holds.delete(id);
      };
    }),
    stopRun: vi.fn(async (id, runId) => {
      if (!running.delete(id)) return false;
      await finish(handles.get(id)!.session, runId, "cancelled");
      return true;
    }),
    stop: vi.fn(async (id) => {
      running.delete(id);
    }),
    archive: vi.fn(async (id) => {
      archived.add(id);
    }),
    workspace: vi.fn(async (id, workspaceRoot) => {
      await event(handles.get(id)!.session, "session/workspace-set", { workspaceRoot });
    }),
    setPermissionMode: vi.fn(async (id, mode) => {
      if (failPermission.has(id)) throw new Error(`permission switch failed: ${id}`);
      // Like the real application: a held session (archived Space) is busy; the same mode is a no-op.
      if (holds.has(id)) throw new Error(`SESSION_BUSY: ${id}`);
      modes.set(id, mode);
    }),
    transcriptPath: (id) => `/transcripts/${id}.md`,
  };
  const board = createBoardSkeleton();
  const errors: unknown[] = [];
  const service = new SpaceManager({
    dataRoot: root,
    defaultWorkDir: root,
    roster,
    board,
    runtime: () => runtime,
    ...options,
    onError: (e) => errors.push(e),
  });
  live = service;
  cleanup.push(() => service.dispose());
  await service.ready();
  const agent = await roster.create({ name: "Coder", model: { model: "openai:gpt-test" as never, thinking: "high" } });
  const detail = await service.create({
    name: "Build",
    instructions: "Build carefully",
    workDir: "/work",
    memberAgentIds: [agent.id],
  });
  return {
    root,
    roster,
    runtime,
    handles,
    cold,
    opened,
    models,
    holds,
    archived,
    runs,
    running,
    modes,
    failPermission,
    service,
    agent,
    detail,
    errors,
    reopen: async () => {
      await service.dispose();
      const next = new SpaceManager({
        dataRoot: root,
        defaultWorkDir: root,
        roster,
        board,
        runtime: () => runtime,
        ...options,
        onError: (e) => errors.push(e),
      });
      cleanup.push(() => next.dispose());
      await next.ready();
      live = next;
      return next;
    },
  };
}
export async function event(session: SessionHandle, type: string, data: RuntimeJsonValue) {
  await session.append({
    type,
    eventVersion: 1,
    source: { ownerPluginId: "actspace.agent-service" },
    data,
    surface: null,
  });
}
export async function begin(session: SessionHandle, wake = true, runId = randomUUID()) {
  const taskId = randomUUID(),
    sessionId = session.header.sessionId;
  await event(session, "plugin/actspace.agent-service/task", {
    sessionId,
    op: "accept",
    taskId,
    submissionId: taskId,
    content: wake ? { kind: "background-wake" } : "user question",
    continuationOf: null,
  });
  await event(session, "plugin/actspace.agent-service/run", { sessionId, op: "start", runId, taskId });
  return runId;
}
export async function finish(
  session: SessionHandle,
  runId: string,
  outcome: string,
  result: RuntimeJsonValue = { finalText: "done", reason: "completed" },
) {
  await event(session, "plugin/actspace.agent-service/run", {
    sessionId: session.header.sessionId,
    op: "finish",
    runId,
    outcome,
    result,
  });
}
export { coreEvent };
