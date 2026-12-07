import type { EngineId } from "@actspace/engine-driver";
import type { EngineSession } from "./types.js";

/** 外部会话编号和记录路径：每一步的 `request/header` 带一份，接旧会话时取最新的一条。 */
export type EngineSessionRef = { readonly engine: EngineId; readonly externalId: string; readonly recordPath?: string };

const ENGINE_SESSION = Symbol.for("actspace.engine-session");

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function engineSessionOf(session: EngineSession): EngineSessionRef | undefined {
  return session.journal.project<EngineSessionRef | undefined>(ENGINE_SESSION, () => undefined, (previous, event) => {
    if (event.type !== "request/header" || !isRecord(event.data) || !isRecord(event.data.engine)) return previous;
    const { id, externalId, recordPath } = event.data.engine;
    if ((id !== "claude-code" && id !== "codex") || typeof externalId !== "string") return previous;
    return { engine: id, externalId, ...(typeof recordPath === "string" ? { recordPath } : {}) };
  });
}
