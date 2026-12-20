import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { onTestFinished } from "vitest";
import type { EvolutionEditDetail, EvolutionHistoryEntry } from "@actspace/shared";
import type { EngineerApplication, EvolutionEdits } from "../service.js";
import type { InputSource } from "../sources.js";

/** 给一条用例用的临时目录，用例结束时删掉。只能在用例里调用。 */
export async function tempRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "p5-engineer-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  return root;
}

/** 等到条件成立；条件是异步后台工作的结果。 */
export async function until(check: () => boolean | Promise<boolean>, what = "condition"): Promise<void> {
  for (let i = 0; i < 400; i++) { if (await check()) return; await new Promise((resolve) => setTimeout(resolve, 5)); }
  throw new Error(`timed out waiting for ${what}`);
}

export type FakeApp = EngineerApplication & {
  readonly calls: { created: unknown[][]; permission: unknown[][]; titles: unknown[][]; submitted: unknown[][]; aborted: unknown[][] };
  idle: boolean;
  taskState: "pending" | "claimed" | "completed" | "failed" | "interrupted";
  runResult?: unknown;
  /** 会话最后一个 `turn/end` 事件的 `data`；不设就读不到事件。 */
  turnEnd?: unknown;
  /** 当前是否有运行在跑。 */
  active: boolean;
  fail?: Error;
};

/** 假的会话启动：记下调用，任务的结局由测试决定（`taskState`）。 */
export function fakeApp(): FakeApp {
  const app: FakeApp = {
    calls: { created: [], permission: [], titles: [], submitted: [], aborted: [] },
    idle: true,
    taskState: "claimed",
    active: true,
    createMainSession: (async (...args: unknown[]) => { if (app.fail) throw app.fail; app.calls.created.push(args); return { sessionId: "engineer-session" }; }) as never,
    updateSessionPermissionMode: (async (...args: unknown[]) => { app.calls.permission.push(args); return {}; }) as never,
    updateSessionMetadata: (async (...args: unknown[]) => { app.calls.titles.push(args); return {}; }) as never,
    submitTask: (async (...args: unknown[]) => { app.calls.submitted.push(args); return { task: { taskId: "task-1" } }; }) as never,
    taskCommand: (async () => ({ snapshot: {
      tasks: [{ taskId: "task-1", state: app.taskState, runId: "run-1" }],
      runs: [{ runId: "run-1", state: app.taskState === "claimed" ? "running" : "completed", result: app.runResult }],
      queue: [],
    } })) as never,
    isRunActive: () => app.active && app.taskState === "claimed",
    abortRun: (async (...args: unknown[]) => { app.calls.aborted.push(args); app.taskState = "interrupted"; return true; }) as never,
    listBackgroundTasks: () => [],
    listSessions: async () => [],
    isIdleForReconfigure: async () => app.idle,
    latestSessionEvent: (async (_sessionId: string, type: string) => type === "turn/end" && app.turnEnd !== undefined ? { type, data: app.turnEnd } : undefined) as never,
  };
  return app;
}

export type FakeEdits = EvolutionEdits & {
  readonly calls: Record<"decide" | "retry", unknown[][]>;
  emit(change: { name: string; status: string; passive: boolean }): void;
  edits: EvolutionEditDetail[];
  history: EvolutionHistoryEntry[];
};

export function fakeEdits(): FakeEdits {
  const listeners = new Set<(change: never) => void>();
  const edits: FakeEdits = {
    calls: { decide: [], retry: [] },
    edits: [], history: [],
    decide: (async (...args: unknown[]) => { edits.calls.decide.push(args); return { outcome: "rejected" }; }) as never,
    retry: (async (...args: unknown[]) => { edits.calls.retry.push(args); return { outcome: "approved", effective: "idle", applied: false }; }) as never,
    evolutionEdits: async (filter?: { readonly agentId?: string }) => filter?.agentId ? edits.edits.filter((edit) => edit.agentId === filter.agentId) : edits.edits,
    evolutionEdit: async (name: string) => edits.edits.find((edit) => edit.id === name),
    evolutionHistory: async () => edits.history,
    subscribe: ((listener: (change: never) => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; }) as never,
    emit: (change) => { for (const listener of listeners) listener(change as never); },
  };
  return edits;
}

export const staticSource = (id: string, body = `概览 ${id}`): InputSource => ({ id, name: `源 ${id}`, description: `说明 ${id}`, access: `读 ${id}`, overview: async () => body });
