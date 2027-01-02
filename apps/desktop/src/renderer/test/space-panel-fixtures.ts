import type {
  BoardNotice, BoardSnapshot, BoardTask, MemberStatus, SpaceDetail, SpaceLibraryEntry, SpaceMemberView, SpaceMessageIndexEntry, SpaceParty,
} from "@actspace/shared";
import { vi } from "vitest";
import type { MessageQueueRuntime } from "../components/composer/use-message-queue";
import { createTaskQueueStore } from "../session/task-queue";
import { createSpaceStore, type Part, type SpaceModel } from "../components/space/model/space-store";

export const SPACE_ID = "spc_test";
export const NOW = Date.parse("2026-12-04T10:00:00.000Z");
export const iso = (minutesAgo: number): string => new Date(NOW - minutesAgo * 60_000).toISOString();

export function makeSpaceQueue(): MessageQueueRuntime {
  return { tasks: createTaskQueueStore(), command: vi.fn(async () => true), refresh: vi.fn(), onCommandFailed: vi.fn() };
}

export function makeMember(agentId: string, over: Partial<SpaceMemberView> = {}): SpaceMemberView {
  return {
    agentId, sessionId: `ses_${agentId}`, addedBy: "coordinator", location: "local", joinedAt: iso(300),
    name: agentId.toUpperCase(), description: "", avatar: 1, local: false, status: "idle", ...over,
  } as SpaceMemberView;
}

export function makeDetail(members: readonly SpaceMemberView[], state: "active" | "archived" = "active", coordinatorStatus: MemberStatus = "idle"): SpaceDetail {
  return {
    space: {
      schemaVersion: 1, id: SPACE_ID, name: "测试 Space", avatar: 0, instructions: "", coordinator: { sessionId: "ses_coord", model: null },
      members, state, createdAt: iso(600),
    },
    coordinator: { sessionId: "ses_coord", model: null, status: coordinatorStatus },
    members,
  } as unknown as SpaceDetail;
}

export const agent = (agentId: string): SpaceParty => ({ kind: "agent", agentId });
export const COORD: SpaceParty = { kind: "coordinator" };
export const USER: SpaceParty = { kind: "user" };

let seq = 0;
export function makeEntry(over: Partial<SpaceMessageIndexEntry> & Pick<SpaceMessageIndexEntry, "kind" | "from" | "to">): SpaceMessageIndexEntry {
  seq += 1;
  return { seq, id: `m${seq}`, at: iso(60 - seq), preview: `消息 ${seq}`, ...over };
}

export function makeTask(id: string, assignee: string, over: Partial<BoardTask> = {}): BoardTask {
  return { id, title: `任务 ${id}`, detail: "", assignee, status: "assigned", createdAt: iso(120), updatedAt: iso(120), ...over };
}

export function makeNotice(id: string, over: Partial<BoardNotice> = {}): BoardNotice {
  return { id, text: `通知 ${id}`, author: { kind: "coordinator" }, createdAt: iso(90), ...over };
}

export const ready = <T,>(value: T): Part<T> => ({ status: "ready", value });

export function makeModel(over: Omit<Partial<SpaceModel>, "board"> & { board?: BoardSnapshot | Part<BoardSnapshot> } = {}): SpaceModel {
  const { board, ...rest } = over;
  const boardPart: Part<BoardSnapshot> = board && "status" in board ? board : ready(board ?? { spaceId: SPACE_ID, version: 0, tasks: [], notices: [] });
  return {
    ...createSpaceStore(SPACE_ID).getState(), phase: "ready", detail: makeDetail([]), board: boardPart,
    messages: ready([]), library: ready([] as readonly SpaceLibraryEntry[]), ...rest,
  };
}
