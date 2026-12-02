import { CONTEXT_TEXTS_SERVICE_ID, type ContextTextsService } from "@actspace/shared";
import { requireService as requireTextsService, serviceKey as textsServiceKey } from "@actspace/cordis-adapter";
import { TEXTS } from "./texts.js";
import { resolveText } from "./texts.js";
import { getService, type CordisContext } from "@actspace/cordis-adapter";
import type { ContextSource } from "@actspace/context-engine";
import { BACKGROUND_TASK_HOST_PORT, type BackgroundTaskHost, type BackgroundTaskRecord } from "@actspace/background-tasks";
import { publish } from "@actspace/context-assembly";

export const BACKGROUND_TASKS_CONTEXT_OWNER = "actspace.context-background-tasks";

/**
 * Running background tasks — Bash commands and background subagents — refreshed once per turn, so the model
 * still knows what is working after compaction or a restart. The engine dedupes an unchanged text and
 * re-mounts it after compaction; a Session that never had background work gets nothing.
 */
export function createBackgroundTasksSource(tasks: Pick<BackgroundTaskHost, "list">, getText?: import("@actspace/shared").ContextTextGetter): ContextSource {
  let turn: string | undefined; let text: string | undefined;
  return { id: "context-background-tasks", owner: BACKGROUND_TASKS_CONTEXT_OWNER, order: 15, criticality: "optional", fields: ["supplements"],
    get: (context, write) => {
      if (turn !== context.request.turnId) { turn = context.request.turnId; text = render(tasks.list(context.request.sessionId), getText); }
      if (text === undefined) return;
      // Ending all tasks writes a closing text instead of removing the list, so earlier prompt-cache prefixes stay valid.
      write({ supplements: [{ id: "background-tasks", owner: BACKGROUND_TASKS_CONTEXT_OWNER, text, sourceEventSeq: -1, afterEventSeq: -1 }] });
    } };
}

function render(all: readonly BackgroundTaskRecord[], getText?: import("@actspace/shared").ContextTextGetter): string | undefined {
  if (all.length === 0) return undefined;
  const running = all.filter(task => task.status === "running").sort((a, b) => a.startedAt - b.startedAt);
  if (running.length === 0) return resolveText("message/supplement/background-tasks-empty", {}, getText);
  return resolveText("message/supplement/background-tasks", { lines: running.map(line).join("\n") }, getText);
}

/** A subagent names its kind label and transcript, so the model can check on it without a tool call. */
function line(task: BackgroundTaskRecord): string {
  const head = `- ${task.taskId} · ${task.kind} · ${task.description}`;
  const started = `started ${localIso(task.startedAt)}`;
  return task.agent ? `${head} · ${task.agent.label} · ${started} · transcript: ${task.agent.transcriptPath}` : `${head} · ${started}`;
}

function localIso(ms: number): string {
  const date = new Date(ms), offset = -date.getTimezoneOffset(), sign = offset >= 0 ? "+" : "-", pad = (value: number) => String(Math.trunc(Math.abs(value))).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}${sign}${pad(offset / 60)}:${pad(offset % 60)}`;
}

export function apply(ctx: CordisContext): void {
  const texts = requireTextsService(ctx, textsServiceKey<ContextTextsService>(CONTEXT_TEXTS_SERVICE_ID), "context-background-tasks");
  if (!ctx.effect) throw new Error("Context text registration requires effect.");
  for (const entry of TEXTS) ctx.effect(() => texts.register(entry));
  const getText: import("@actspace/shared").ContextTextGetter = (id, variables) => texts.get(id, variables);
  const tasks = getService(ctx, BACKGROUND_TASK_HOST_PORT);
  // 只给主 Agent：子智能体（含 fork）不能发起后台任务，清单对它们没有意义。
  publish(ctx, "background-tasks", () => createBackgroundTasksSource(tasks ?? { list: () => [] }, getText), ["main"]);
}
