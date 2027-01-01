import { randomUUID } from "node:crypto";
import {
  HostError,
  type HostNotification,
  type HostObservation,
  type HostParams,
  type HostTopicEvent,
  type SessionTopicEvent,
} from "@actspace/shared/host-protocol";
import type { LiveOutputPage } from "@actspace/shared/runtime-v2";
import type { HostRequestContext } from "./server.js";

type Output = { runId: string; revision: number };
type Subscription = {
  id: string;
  generation: number;
  topic: string;
  connectionId: string;
  deviceId: string;
  send(event: HostNotification): void;
  release?(): void;
  revision: number;
  replied: boolean;
  buffer: HostNotification[];
  bytes: number;
  overflow: boolean;
  baseline?: Output;
  pausedRun?: string;
  timer?: ReturnType<typeof setTimeout>;
};
type Value = HostNotification["value"];

function ownText(value: Value, topic: string, run: string) {
  return value.kind === "live" && value.event.sessionId === topic && value.event.agentRunId === run &&
    (value.event.kind === "assistant-delta" || value.event.kind === "reasoning-delta");
}

/** One bounded queue per observation. Work per delta depends on current subscribers, never journal length. */
export class HostObservations {
  #cursor = 0;
  #generation = 0;
  readonly #subscriptions = new Map<string, Subscription>();
  readonly #topics = new Map<string, Set<Subscription>>();
  readonly #connections = new Map<string, Set<string>>();
  readonly #offline = new Set<(deviceId: string) => void>();
  constructor(
    readonly epoch: string,
    readonly hostId: string,
  ) {}

  publish(topic: string, value: HostTopicEvent | SessionTopicEvent): void {
    this.#publish(topic, value);
  }
  publishTo(connectionId: string, value: HostTopicEvent): void {
    this.#publish("host", value, (s) => s.connectionId === connectionId);
  }
  publishDevice(deviceId: string, value: HostTopicEvent): void {
    this.#publish("host", value, (s) => s.deviceId === deviceId);
  }
  onOffline(listener: (deviceId: string) => void) {
    this.#offline.add(listener);
    return () => this.#offline.delete(listener);
  }
  #event(s: Subscription, value: Value, cursor: number): HostNotification {
    return {
      subscriptionId: s.id,
      generation: s.generation,
      epoch: this.epoch,
      sourceHostId: this.hostId,
      sourceEpoch: this.epoch,
      cursor,
      value,
    };
  }
  #publish(topic: string, value: Value, matches?: (s: Subscription) => boolean) {
    const cursor = ++this.#cursor;
    const subscribers = this.#topics.get(topic);
    if (!subscribers) return;
    for (const s of subscribers) {
      if ((matches && !matches(s)) || s.overflow || (s.pausedRun && ownText(value, topic, s.pausedRun))) continue;
      s.revision = cursor;
      const event = this.#event(s, value, cursor);
      if (s.replied && !s.baseline) s.send(event);
      else {
        s.bytes += Buffer.byteLength(JSON.stringify(event));
        if (s.bytes > 8 * 1024 * 1024 || s.buffer.length >= 4096) this.#overflow(s);
        else s.buffer.push(event);
      }
    }
  }
  #overflow(s: Subscription) {
    s.overflow = true;
    s.buffer.length = 0;
    this.#flush(s);
  }
  #flush(s: Subscription) {
    if (!s.replied || !this.#subscriptions.has(s.id)) return;
    if (s.overflow) {
      this.#remove(s);
      s.send(this.#event(s, { kind: "resync-required", reason: "overflow" }, ++this.#cursor));
    } else if (!s.baseline) {
      clearTimeout(s.timer);
      for (const event of s.buffer) s.send(event);
      s.buffer = [];
      s.bytes = 0;
    }
  }
  /** 仅跳过指定订阅本轮的文字，底稿仍由运行维护。审批和结束事件无需等待后台分页。 */
  pauseOutput(target: HostParams<"sessions.pauseOutput">, context: HostRequestContext) {
    const s = this.#subscriptions.get(target.subscriptionId);
    if (!s || s.connectionId !== context.connectionId || s.generation !== target.generation || s.topic !== target.sessionId)
      throw new HostError("FORBIDDEN", "Unknown subscription generation");
    if (s.baseline && s.baseline.runId !== target.runId) throw new HostError("CONFLICT", "Output run changed", true);
    s.pausedRun = target.runId;
    if (!s.baseline) return;
    context.afterReply(() => {
      s.buffer = s.buffer.filter(event => !ownText(event.value, s.topic, target.runId));
      delete s.baseline;
      this.#flush(s);
    });
  }
  /** A page is visible only after the JSON-RPC reply. Other connections advance independently. */
  outputSent(sessionId: string, page: LiveOutputPage, context: HostRequestContext) {
    const waiting = [...(this.#topics.get(sessionId) ?? [])].filter(
      (s) =>
        s.connectionId === context.connectionId &&
        s.baseline?.runId === page.runId &&
        // Revisions are global. An empty final page can end on another session's revision.
        (page.next >= s.baseline.revision || (!page.chunks.length && page.revision >= s.baseline.revision)),
    );
    context.afterReply(() => {
      for (const s of waiting) {
        delete s.baseline;
        this.#flush(s);
      }
    });
  }
  async observe<T>(
    topic: string,
    read: () => Promise<T>,
    context: HostRequestContext,
    options: { output?(snapshot: T): Output | null; release?(): void } = {},
  ): Promise<HostObservation<T>> {
    const id = randomUUID(),
      { connectionId, deviceId } = context;
    const s: Subscription = {
      id,
      connectionId,
      deviceId,
      topic,
      generation: ++this.#generation,
      send: (event) => context.notify("host.event", event),
      release: options.release,
      revision: 0,
      replied: false,
      overflow: false,
      buffer: [],
      bytes: 0,
    };
    this.#subscriptions.set(id, s);
    const subscribers = this.#topics.get(topic);
    if (subscribers) subscribers.add(s);
    else this.#topics.set(topic, new Set([s]));
    const ids = this.#connections.get(connectionId);
    if (ids) ids.add(id);
    else {
      this.#connections.set(connectionId, new Set([id]));
      context.onClose(() => {
        for (const key of this.#connections.get(connectionId) ?? []) this.unobserve(key, connectionId);
        this.#connections.delete(connectionId);
      });
    }
    try {
      for (let attempt = 0; attempt < 8; attempt++) {
        const before = s.revision;
        const snapshot = await read();
        if (!this.#subscriptions.has(id) || s.overflow)
          throw new HostError("LIMIT_EXCEEDED", "Observation expired; resubscribe", true);
        if (before !== s.revision) continue;
        s.buffer = [];
        s.bytes = 0;
        const output = options.output?.(snapshot);
        s.baseline = output && output.revision > 0 ? output : undefined;
        if (s.baseline) s.timer = setTimeout(() => this.#overflow(s), 60_000).unref();
        context.afterReply(() => {
          s.replied = true;
          this.#flush(s);
        });
        return {
          subscriptionId: id,
          generation: s.generation,
          epoch: this.epoch,
          sourceHostId: this.hostId,
          sourceEpoch: this.epoch,
          cursor: this.#cursor,
          snapshot,
        };
      }
      throw new HostError("CONFLICT", "Session changed during snapshot; retry", true);
    } catch (error) {
      this.#remove(s);
      throw error;
    }
  }
  hasSubscribers(topic: string, deviceId?: string): boolean {
    const subscribers = this.#topics.get(topic);
    if (!subscribers) return false;
    if (!deviceId) return true;
    for (const s of subscribers) if (s.deviceId === deviceId) return true;
    return false;
  }
  #remove(s: Subscription) {
    if (!this.#subscriptions.delete(s.id)) return;
    const subscribers = this.#topics.get(s.topic);
    subscribers?.delete(s);
    if (!subscribers?.size) this.#topics.delete(s.topic);
    this.#connections.get(s.connectionId)?.delete(s.id);
    clearTimeout(s.timer);
    s.buffer.length = 0;
    s.release?.();
    if (s.topic === "host" && !this.hasSubscribers("host", s.deviceId))
      for (const notify of this.#offline) notify(s.deviceId);
  }
  unobserve(id: string, connectionId: string): void {
    const s = this.#subscriptions.get(id);
    if (s && s.connectionId !== connectionId)
      throw new HostError("FORBIDDEN", "Subscription belongs to another connection");
    if (s) this.#remove(s);
  }
  dispose(): void {
    for (const s of this.#subscriptions.values()) this.#remove(s);
    this.#connections.clear();
    this.#offline.clear();
  }
}
