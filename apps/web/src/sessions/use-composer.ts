import { isRecord } from "@actspace/shared/host-protocol";
import type { PermissionMode, TaskSnapshot } from "@actspace/shared/runtime-v2";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useHost, useHostConnection, useHostsStore } from "../connection/use-hosts";

import { useSessionObservation, type SessionObservation } from "./use-session-observation";
import { randomId } from "./random-id";

export type ComposerClient = { call(method: string, params?: Record<string, unknown>): Promise<unknown> };
export type ComposerDeps = {
  readonly client: ComposerClient;
  readonly sessionId: string;
  readonly applyTasks: (snapshot: TaskSnapshot) => void;
  readonly modeRevision: () => number | null;
  readonly taskRevision: () => number | null;
  readonly randomId?: () => string;
  /** 未确认的提交；跨 controller（重连换 client）保留，才能沿用同一个 submissionId。 */
  readonly pending?: { current: { text: string; id: string } | null };
};

const isConflict = (error: unknown) => isRecord(error) && (error.kind === "CONFLICT" || error.code === "REVISION_CONFLICT");
type CommandResult = { snapshot: TaskSnapshot; error?: string };

/** 输入框要发的所有 RPC（非 React，便于测试）。失败一律抛出，由调用方显示原因。 */
export class ComposerController {
  readonly #box: { current: { text: string; id: string } | null };
  constructor(private readonly deps: ComposerDeps) { this.#box = deps.pending ?? { current: null }; }

  /** 同一段文字重试沿用同一个 submissionId（Host 按它去重）；文字变了才换新的。 */
  async send(text: string): Promise<void> {
    const content = text.trim();
    if (!content) return;
    const id = this.#box.current?.text === content ? this.#box.current.id : (this.#box.current = { text: content, id: (this.deps.randomId ?? randomId)() }).id;
    await this.deps.client.call("tasks.submit", { sessionId: this.deps.sessionId, submissionId: id, content });
    this.#box.current = null;
  }

  async #command(params: Record<string, unknown>): Promise<CommandResult> {
    const result = await this.deps.client.call("tasks.command", { sessionId: this.deps.sessionId, ...params }) as CommandResult;
    if (result?.snapshot) this.deps.applyTasks(result.snapshot);
    return result;
  }

  async stop(runId: string): Promise<void> {
    const result = await this.#command({ op: "stop", runId });
    if (result.error) throw new Error(result.error);
  }

  /** 撤回排队消息；revision 过期（CONFLICT）时取最新快照重试一次。 */
  async cancel(taskId: string): Promise<void> {
    await this.#revisionCommand({ op: "cancel", taskId });
  }

  /** 停止或失败后的队列只能由用户显式恢复；提交新消息不解除暂停。 */
  async resume(): Promise<void> {
    await this.#revisionCommand({ op: "resume" });
  }

  async #revisionCommand(params: Record<string, unknown>): Promise<void> {
    const attempt = async (revision: number) => {
      const result = await this.#command({ ...params, revision });
      if (result.error) throw Object.assign(new Error(result.error), { code: result.error });
    };
    const known = this.deps.taskRevision();
    try { await attempt(known ?? (await this.#command({ op: "snapshot" })).snapshot.revision); }
    catch (error) {
      if (!isConflict(error)) throw error;
      await attempt((await this.#command({ op: "snapshot" })).snapshot.revision);
    }
  }

  /** 切换权限模式；CONFLICT 时重新取 revision 再试一次，仍失败就抛出。 */
  async setPermissionMode(permissionMode: PermissionMode): Promise<void> {
    const update = (revision: number) => this.deps.client.call("sessions.update", { sessionId: this.deps.sessionId, patch: { permissionMode, expectedRevision: revision } });
    const fresh = async () => {
      const page = await this.deps.client.call("sessions.page", { sessionId: this.deps.sessionId }) as { snapshot?: { agentModeRevision?: number } };
      return page.snapshot?.agentModeRevision ?? 0;
    };
    try { await update(this.deps.modeRevision() ?? await fresh()); }
    catch (error) {
      if (!isConflict(error)) throw error;
      await update(await fresh());
    }
  }

  async setModel(modelId: string | null): Promise<void> {
    const result = await this.#command({ op: "configure", configuration: modelId === null ? {} : { model: modelId } });
    if (result.error) throw new Error(result.error);
  }
}

const draftKey = (hostId: string, sessionId: string) => `actspace.web.draft.${JSON.stringify([hostId, sessionId])}`;
const prefsKey = (hostId: string, sessionId: string) => `actspace.web.model.${JSON.stringify([hostId, sessionId])}`;
function readStorage(key: string): string | null { try { return sessionStorage.getItem(key); } catch { return null; } }
function writeStorage(key: string, value: string | null): void { try { if (value) sessionStorage.setItem(key, value); else sessionStorage.removeItem(key); } catch { /* 草稿丢了不影响使用 */ } }
const reason = (error: unknown, fallback: string) => error instanceof Error && error.message ? error.message : fallback;

/** 两参数时自行观察；页面已有 observation 时可传第三参数，避免重复订阅。 */
export function useComposer(hostId: string, sessionId: string, provided?: SessionObservation) {
  const own = useSessionObservation(hostId, sessionId, provided === undefined);
  const observation = provided ?? own;
  const host = useHost(hostId);
  const connection = useHostConnection(hostId);
  const maintenance = host?.maintenance ?? false;
  const store = useHostsStore();
  const key = draftKey(hostId, sessionId);
  const [draftState, setDraftState] = useState(() => ({ key, text: readStorage(key) ?? "" }));
  const draft = draftState.key === key ? draftState.text : readStorage(key) ?? "";
  const [sending, setSending] = useState(false);
  const [resuming, setResuming] = useState(false);
  const resumePending = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const [prefs, setPrefs] = useState<{ key: string; model: string | null }>(() => ({ key, model: readStorage(prefsKey(hostId, sessionId)) }));
  const latest = useMemo<{ current: SessionObservation | null }>(() => ({ current: null }), [hostId, sessionId]);
  latest.current = observation;
  // 未确认的提交按服务器与会话隔离；重连换 client 时沿用同一身份。
  const pending = useMemo<{ current: { text: string; id: string } | null }>(() => ({ current: null }), [hostId, sessionId]);
  const currentKey = useRef(key);
  currentKey.current = key;
  const client = connection?.client ?? null;
  const controller = useMemo(() => client ? new ComposerController({
    client, sessionId, pending, applyTasks: snapshot => latest.current!.applyTasks(snapshot),
    modeRevision: () => latest.current!.agentModeRevision, taskRevision: () => latest.current!.tasks?.revision ?? null,
  }) : null, [client, sessionId, pending, latest]);
  useEffect(() => { setSending(false); setResuming(false); resumePending.current = false; setError(null); }, [key]);
  const setDraft = useCallback((text: string) => { setDraftState({ key, text }); writeStorage(key, text); }, [key]);
  const guard = useCallback(async (fallback: string, run: (controller: ComposerController) => Promise<void>): Promise<boolean> => {
    if (!controller) { setError("已断开，正在重连…"); return false; }
    try { await run(controller); if (currentKey.current === key) setError(null); return true; }
    catch (failure) { store.reportError(hostId, failure); if (currentKey.current === key) setError(reason(failure, fallback)); return false; }
  }, [controller, store, hostId, key]);
  const send = useCallback(async (): Promise<boolean> => {
    const text = draft.trim();
    if (!text || sending || maintenance) return false;
    setSending(true);
    const ok = await guard("发送失败，请重试", c => c.send(text));
    if (currentKey.current === key) { setSending(false); if (ok) setDraft(""); }
    else if (ok) writeStorage(key, null);
    return ok;
  }, [draft, sending, maintenance, guard, setDraft, key]);
  const stop = useCallback(async () => {
    const runId = latest.current!.runId;
    if (runId) await guard("停止失败", c => c.stop(runId));
  }, [guard, latest]);
  const cancel = useCallback((taskId: string) => guard("撤回失败", c => c.cancel(taskId)), [guard]);
  const resume = useCallback(async () => {
    if (resumePending.current || !connection || maintenance) return;
    resumePending.current = true; setResuming(true);
    try { await guard("恢复队列失败，请重试", c => c.resume()); }
    finally { if (currentKey.current === key) { resumePending.current = false; setResuming(false); } }
  }, [connection, maintenance, guard, key]);
  const setModel = useCallback(async (model: string | null) => {
    if (maintenance) return false;
    const ok = await guard("切换模型失败，请重试", c => c.setModel(model));
    if (ok) { if (currentKey.current === key) setPrefs({ key, model }); writeStorage(prefsKey(hostId, sessionId), model); }
    return ok;
  }, [guard, key, hostId, sessionId, maintenance]);
  const setPermissionMode = useCallback(async (mode: PermissionMode) => {
    if (maintenance) return false;
    const ok = await guard("切换权限失败，请重试", c => c.setPermissionMode(mode));
    if (ok) await observation.refresh().catch(failure => { store.reportError(hostId, failure); if (currentKey.current === key) setError(reason(failure, "读取权限失败")); });
    return ok;
  }, [guard, observation, store, hostId, maintenance, key]);
  const model = prefs.key === key ? prefs.model : readStorage(prefsKey(hostId, sessionId));
  return { draft, setDraft, send, sending, stop, cancel, cancelQueued: cancel, resume, resuming, setModel, setPermissionMode, model,
    permissionMode: observation.permissionMode, error, clearError: () => setError(null), connected: connection !== null, maintenance, observation };
}
