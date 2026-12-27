import { createSubagentListState, projectSubagentTranscript, subagentListItems } from "@actspace/client/desktop-main";
import type { SessionEvent, SubagentListItem } from "@actspace/shared";
import type { DesktopRpc } from "../service";
import { SubagentActivityBoard } from "../runtime-v2/subagent-activity";
import { remoteSessionKey } from "./session-router";
import { fullConversation } from "./projection";
import { RemoteSessionCache } from "./session-cache";
import type { SessionPanelName, SessionPanelResult, SessionRef } from "@actspace/shared/host-protocol";
import type { BackgroundBashTaskView, RuntimeSessionObservation } from "@actspace/shared/runtime-v2";
type PanelOf<N extends SessionPanelName> = Extract<SessionPanelResult, { panel: N }>;

/** 运行中的面板内容在没有变化通知时，最多这么久重读一次（兜底，不低于 1 秒）。 */
export const RUNNING_REFRESH_MS = 5000;
/** 子 Agent 的过程只能整段重读；同一个子 Agent 至少隔这么久才再问 Host。 */
export const TRANSCRIPT_MIN_INTERVAL_MS = 1000;
const CACHE_LIMIT = 32;

/** 模型、累计用量和运行状态随树一次返回，不为每个子会话另读历史。 */
export function remoteSubagentItems(panel: PanelOf<"subagents">): SubagentListItem[] {
  return subagentListItems({ ...createSubagentListState(), tree: panel.tree }).map(item => {
    const facts = panel.childFacts?.[item.agentId];
    if (!facts) return item;
    return { ...item,
      ...(facts.model ? { model: facts.model } : {}),
      ...(facts.totalTokens !== undefined ? { totalTokens: facts.totalTokens } : {}),
      ...(facts.activity && item.status === "running" ? { activity: facts.activity } : {}),
    };
  });
}

export function remoteBackgroundTasks(panel: PanelOf<"background-tasks">): BackgroundBashTaskView[] {
  return [...panel.tasks];
}

/** 子 Agent 的会话页（`sessions.page` 读子会话 id）→ 面板里的对话记录。窗口只含最近的事件，运行中没有尚未落盘的文字。 */
export function remoteSubagentTranscript(observation: RuntimeSessionObservation): SessionEvent[] {
  return observation.window ? projectSubagentTranscript(observation.snapshot, observation.window.events) : [];
}

type Held = { value: SessionPanelResult; at: number; dirty: boolean };

/**
 * 按会话缓存三个面板的内容。Host 有变化时（`projection`、`tasks`、`session-changed` 事件）`invalidate`，
 * 下一次读才去问 Host；没变化就直接返回缓存，renderer 面板的定时读取不会变成对 Host 的轮询。
 */
export class RemotePanels {
  readonly activity = new SubagentActivityBoard();
  readonly #hosts = new Map<string, symbol>();
  #generation(host: string) {
    if (!this.#hosts.has(host)) this.#hosts.set(host, Symbol());
    return this.#hosts.get(host)!;
  }
  clear() {
    this.#hosts.clear();
    this.#held.clear();
    this.#inflight.clear();
    this.#versions.clear();
    this.#transcripts.clear();
    this.activity.clear();
  }
  readonly #held = new Map<string, Held>();
  readonly #inflight = new Map<string, Promise<SessionPanelResult>>();
  readonly #versions = new Map<string, number>();
  readonly #transcripts = new Map<string, {
    events: SessionEvent[];
    at: number;
    snapshot: Pick<RuntimeSessionObservation["snapshot"], "historyGeneration" | "throughJournalSeq">;
  }>();
  constructor(private readonly hosts: DesktopRpc, private readonly now: () => number = Date.now,
    private readonly cache = new RemoteSessionCache(hosts, "")) {}

  forgetSession(ref: SessionRef) {
    const id = `${ref.hostId}\0${ref.sessionId}`, base = id + "\0";
    this.#transcripts.delete(id);
    this.#versions.delete(base);
    for (const key of this.#inflight.keys()) if (key.startsWith(base)) this.#inflight.delete(key);
    for (const key of this.#held.keys()) if (key.startsWith(base)) this.#held.delete(key);
  }

  /** Host 报告这个会话有变化。 */
  invalidate(ref: SessionRef): void {
    const prefix = `${ref.hostId}\0${ref.sessionId}\0`;
    for (const key of this.#held.keys()) if (key.startsWith(prefix)) this.#held.get(key)!.dirty = true;
    if (this.#versions.has(prefix)) this.#versions.set(prefix, (this.#versions.get(prefix) ?? 0) + 1);
  }
  /** Host 断开或移除后，里面的内容不再可信。 */
  forgetHost(hostId: string): void {
    this.#hosts.delete(hostId);
    for (const key of this.#inflight.keys()) if (key.startsWith(`${hostId}\0`)) this.#inflight.delete(key);
    for (const key of this.#versions.keys()) if (key.startsWith(`${hostId}\0`)) this.#versions.delete(key);
    for (const key of [...this.#held.keys()]) if (key.startsWith(`${hostId}\0`)) this.#held.delete(key);
    for (const key of [...this.#transcripts.keys()]) if (key.startsWith(`${hostId}\0`)) this.#transcripts.delete(key);
  }

  async subagents(ref: SessionRef): Promise<SubagentListItem[]> {
    const panel = await this.#panel(ref, "subagents") as PanelOf<"subagents">;
    return remoteSubagentItems(panel).map(item => {
      const activity = item.status === "running" && this.activity.label(remoteSessionKey({ ...ref, sessionId: item.agentId }));
      return activity ? { ...item, activity } : item;
    });
  }
  async backgroundTasks(ref: SessionRef): Promise<BackgroundBashTaskView[]> { return remoteBackgroundTasks(await this.#panel(ref, "background-tasks") as PanelOf<"background-tasks">); }

  async transcript(hostId: string, childSessionId: string): Promise<SessionEvent[]> {
    const key = `${hostId}\0${childSessionId}`, held = this.#transcripts.get(key);
    if (held && this.now() - held.at < TRANSCRIPT_MIN_INTERVAL_MS) return held.events;
    const generation = this.#generation(hostId);
    const observation = await fullConversation(beforeSeq => {
      if (generation !== this.#hosts.get(hostId)) throw new Error("服务已断开");
      const query = { sessionId: childSessionId, ...(beforeSeq === undefined ? {} : { beforeSeq }) };
      return this.cache.read("sessions.page", query, hostId);
    });
    if (generation !== this.#hosts.get(hostId)) throw new Error("服务已断开");
    const current = this.#transcripts.get(key);
    const { historyGeneration, throughJournalSeq } = observation.snapshot;
    if (current?.snapshot.historyGeneration !== undefined && historyGeneration !== undefined &&
        current.snapshot.historyGeneration > historyGeneration) throw new Error("会话历史已变更，请重新读取");
    if (current && current.snapshot.historyGeneration === historyGeneration &&
        current.snapshot.throughJournalSeq > throughJournalSeq) return current.events;
    const events = remoteSubagentTranscript(observation);
    this.#transcripts.delete(key);
    if (this.#transcripts.size >= CACHE_LIMIT) this.#transcripts.delete(this.#transcripts.keys().next().value!);
    this.#transcripts.set(key, { events, at: this.now(), snapshot: { historyGeneration, throughJournalSeq } });
    return events;
  }

  #panel(ref: SessionRef, panel: SessionPanelName): Promise<SessionPanelResult> {
    const base = `${ref.hostId}\0${ref.sessionId}\0`, key = base + panel, held = this.#held.get(key);
    if (held && !held.dirty && !(this.#running(held.value) && this.now() - held.at >= RUNNING_REFRESH_MS)) return Promise.resolve(held.value);
    const pending = this.#inflight.get(key);
    if (pending) return pending;
    const version = this.#versions.get(base) ?? 0;
    const generation = this.#generation(ref.hostId);
    this.#versions.set(base, version);
    const operation: Promise<SessionPanelResult> = this.hosts.request("sessions.panel",
      { sessionId: ref.sessionId, panel }, ref.hostId).then(value => {
      if (generation !== this.#hosts.get(ref.hostId)) throw new Error("服务已断开");
      if (this.#inflight.get(key) !== operation) throw new Error("会话历史已变更，请重新读取");
      if (value.panel !== panel) throw new Error("Host answered another panel");
      this.#held.delete(key);
      if (this.#held.size >= CACHE_LIMIT) this.#held.delete(this.#held.keys().next().value!);
      // 读取期间 Host 又报告了变化：这份内容下次读取时重读。
      this.#held.set(key, { value, at: this.now(), dirty: (this.#versions.get(base) ?? 0) !== version });
      return value;
    }).finally(() => {
      if (this.#inflight.get(key) !== operation) return;
      this.#inflight.delete(key);
      if (![...this.#inflight.keys()].some(k => k.startsWith(base))) this.#versions.delete(base);
    });
    this.#inflight.set(key, operation);
    return operation;
  }

  #running(value: SessionPanelResult): boolean {
    if (value.panel === "subagents") return value.runningCount > 0;
    if (value.panel === "background-tasks") return value.tasks.some(task => task.status === "running");
    return false;
  }
}
