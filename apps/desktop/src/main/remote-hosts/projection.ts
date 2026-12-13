import type { RuntimeDesktopSessionProjection, RuntimeEventWindow, RuntimeSessionObservation, RuntimeSessionSnapshot } from "@actspace/shared/runtime-v2";
import { remoteSessionKey } from "./session-router";
import { displayCall } from "./hand-presentation";
import { hasHistoryGeneration } from "@actspace/shared/host-protocol";

function validCursor({ fromSeq, beforeSeq }: RuntimeEventWindow) {
  return Number.isSafeInteger(fromSeq) && fromSeq >= 0 && beforeSeq === (fromSeq === 0 ? null : fromSeq);
}

/** Only explicit transcript reads need the whole conversation. Keep the newest projection and
 * collect the window-scoped facts in a single pass, including turns split by the byte limit. */
export async function fullConversation(read: (beforeSeq?: number) => Promise<RuntimeSessionObservation>) {
  const latest = await read();
  if (!latest.window) throw new Error("Host omitted session history window");
  if (!hasHistoryGeneration(latest.snapshot)) throw new Error("会话历史缺少代次");
  let first = latest.window;
  if (!validCursor(first)) throw new Error("会话历史分页不完整");
  if (first.beforeSeq === null) return latest;
  const windows = [first], snapshots = [latest.snapshot];
  const deferred = new Set(latest.deferredToolCalls);
  while (first.beforeSeq !== null) {
    const before = first.beforeSeq;
    const page = await read(before);
    if (!hasHistoryGeneration(page.snapshot) || page.snapshot.historyGeneration !== latest.snapshot.historyGeneration)
      throw new Error("会话历史已变更，请重新读取");
    const window = page.window;
    if (page.sessionId !== latest.sessionId || !window?.events.length || window.throughJournalSeq !== before - 1 ||
        window.fromSeq >= before || !validCursor(window))
      throw new Error("会话历史分页不完整");
    windows.push(window);
    snapshots.push(page.snapshot);
    for (const call of page.deferredToolCalls) deferred.add(call);
    first = window;
  }
  windows.reverse();
  snapshots.reverse();
  const messages = new Map(snapshots.flatMap(s => s.messages.map(m => [m.messageId, m] as const)));
  const tools = new Map(snapshots.flatMap(s => s.tools.map(t => [t.callId, t] as const)));
  return { ...latest, deferredToolCalls: [...deferred],
    snapshot: { ...latest.snapshot, messages: [...messages.values()], tools: [...tools.values()] },
    window: { ...first, throughJournalSeq: latest.window.throughJournalSeq, beforeSeq: null,
      // Prompt and tool-set records carried into the next page already occur in an older one.
      events: windows.flatMap(w => w.events.filter(event => event.seq >= w.fromSeq)),
      support: windows.flatMap(w => w.support ?? []),
      deferredDetails: windows.flatMap(w => w.deferredDetails ?? []) } };
}

/** Project a display copy. The cached service record keeps its original identity. */
export function desktopRemoteObservation(hostId: string, value: RuntimeSessionObservation): RuntimeSessionObservation {
  if (!hostId) {
    if (!value.window || !value.window.events.some(event => event.type === "tool/call")) return value;
    return { ...value, window: { ...value.window, events: value.window.events.map(displayCall) } };
  }
  const key = remoteSessionKey({ hostId, sessionId: value.sessionId });
  return { ...value, sessionId: key, snapshot: remoteSnapshot(hostId, value.snapshot), projection: { ...value.projection, sessionId: key },
    ...(value.window ? { window: { ...value.window, events: value.window.events.map(event => ({ ...displayCall(event), sessionId: key })),
      deferredDetails: value.window.deferredDetails?.map(detail => ({ ...detail, sessionId: key })) } } : {}),
  };
}
export function desktopRemotePage(hostId: string, value: RuntimeSessionObservation): RuntimeDesktopSessionProjection {
  const observation = desktopRemoteObservation(hostId, value);
  if (!observation.window) throw new Error("Host omitted session history window");
  return { kind: "session-projection", schemaVersion: 1, sessionId: observation.sessionId, throughJournalSeq: observation.projection.throughJournalSeq,
    snapshot: observation.snapshot, values: observation.projection.values, window: observation.window, activeMessageIds: observation.activeMessageIds, deferredToolCalls: observation.deferredToolCalls, watermarks: observation.watermarks };
}
function remoteSnapshot(hostId: string, snapshot: RuntimeSessionSnapshot): RuntimeSessionSnapshot {
  const sessionId = remoteSessionKey({ hostId, sessionId: snapshot.sessionId });
  return { ...snapshot, sessionId, sessionGrants: snapshot.sessionGrants.map(grant => ({ ...grant, sessionId })) };
}
