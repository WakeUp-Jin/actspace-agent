import { readdir, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { RuntimeSessionListItem } from "@actspace/shared/runtime-v2";
import { sessionsRoot, transcriptPath } from "./paths.js";

/** 只补缺失或落后于日志的记录；逐个处理，避免几百个会话同时占用内存。 */
export async function backfillTranscripts(dataRoot: string, renderer: { render(sessionId: string): Promise<void> }): Promise<readonly string[]> {
  const root = sessionsRoot(dataRoot);
  const entries = await readdir(root, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
  const generated: string[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const target = transcriptPath(dataRoot, entry.name);
    const [journal, transcript] = await Promise.all([
      stat(join(dirname(target), "journal.jsonl")).catch((error: NodeJS.ErrnoException) => { if (error.code === "ENOENT") return null; throw error; }),
      stat(target).catch((error: NodeJS.ErrnoException) => { if (error.code === "ENOENT") return null; throw error; }),
    ]);
    if (journal && (!transcript || transcript.mtimeMs < journal.mtimeMs)) {
      await renderer.render(entry.name);
      generated.push(entry.name);
    }
    await new Promise<void>(resolve => setImmediate(resolve));
  }
  return generated;
}

/** listSessions 的原始列表转为 JSONL；不能传已过滤子会话的侧栏列表。 */
export function sessionInventory(dataRoot: string, sessions: readonly RuntimeSessionListItem[], updatedAfter?: string, models: ReadonlyMap<string, string> = new Map()): string {
  const rows = sessions.filter(session => !session.harnessEngineer).map(session => {
    const lineage = session.lineage as { origin?: string } | null;
    const kind = lineage?.origin === "fork" ? "分叉" : lineage?.origin === "side-chat" ? "侧边对话" : lineage?.origin === "delegation" ? "委派子会话" : "主会话";
    return JSON.stringify({
      id: session.sessionId, title: session.metadata.title, createdAt: session.createdAt, updatedAt: session.updatedAt,
      workspaceRoot: session.workspaceRoot, model: models.get(session.sessionId) ?? "", kind, turnCount: session.completedTurnCount ?? 0,
      transcriptPath: transcriptPath(dataRoot, session.sessionId),
      ...(session.ownerAgentId ? { ownerAgentId: session.ownerAgentId } : {}),
      ...(session.space ? { space: session.space } : {}),
      updatedSinceLastRun: updatedAfter === undefined || Date.parse(session.updatedAt) > Date.parse(updatedAfter),
    });
  });
  return rows.length ? `${rows.join("\n")}\n` : "";
}
