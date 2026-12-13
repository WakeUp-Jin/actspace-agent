import { createHash, randomUUID } from "node:crypto";
import { mkdir, open, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { SessionEventEnvelopeV1 } from "@actspace/session-journal";
import type { SessionStore } from "@actspace/session-persistence";
import { INBOX_WAKE_SOURCES, isInboxSource } from "@actspace/shared/runtime-v2";
import { fields } from "./restart.js";
import { QUEUE_EVENT, RUN_EVENT, TASK_EVENT } from "./task-events.js";

function digest(entries: unknown) {
  return createHash("sha256").update(JSON.stringify(entries)).digest("hex");
}

/** One writer per data directory. The index is only a hint, never permission to run. */
export class RestartCandidates {
  readonly #path: string;
  readonly #items = new Map<string, string>();
  #tail: Promise<void> = Promise.resolve();
  constructor(root: string) { this.#path = join(root, "run", "restart-candidates.json"); }

  async install(store: SessionStore): Promise<void> {
    try {
      const saved = JSON.parse(await readFile(this.#path, "utf8"));
      if (saved?.version !== 1 || !Array.isArray(saved.entries) || digest(saved.entries) !== saved.checksum) throw new Error("Invalid candidate checksum");
      for (const item of saved.entries) {
        if (!Array.isArray(item) || item.length !== 2 || !item.every(x => typeof x === "string" && x.length) || this.#items.has(item[0])) throw new Error("Invalid candidate entry");
        this.#items.set(item[0], item[1]);
      }
    } catch {
      // Cold rebuild only. Keep unreadable sessions for per-session repair and diagnostics.
      this.#items.clear();
      for (const id of await store.listSessionIds()) {
        try {
          const inspected = await store.inspect(id);
          if (inspected.header?.lineage?.origin === "delegation") continue;
          if (inspected.accessState === "read-write" && !activity(id, inspected.events).busy()) continue;
        } catch { /* retry at recovery */ }
        this.#items.set(id, randomUUID());
      }
      await this.#save();
    }
    store.activity = (id, seed) => {
      const state = activity(id, seed);
      let ticket = this.#items.get(id);
      return {
        before: events => {
          let add = false;
          for (const event of events) if (state.apply(event)) add = true;
          if (add) {
            ticket = randomUUID();
            this.#items.set(id, ticket);
            return this.#save();
          }
        },
        flushed: seq => {
          if (ticket && this.#items.get(id) === ticket && state.seq <= seq && !state.busy()) {
            this.#items.delete(id);
            ticket = undefined;
            return this.#save();
          }
        },
      };
    };
  }
  ids(): string[] { return [...this.#items.keys()]; }
  has(id: string) { return this.#items.has(id); }
  #save(): Promise<void> {
    const save = this.#tail.then(async () => {
      const dir = dirname(this.#path);
      await mkdir(dir, { recursive: true, mode: 0o700 });
      const entries = [...this.#items];
      const temp = this.#path + "." + randomUUID();
      try {
        await writeFile(temp, JSON.stringify({ version: 1, entries, checksum: digest(entries) }), { flag: "wx", mode: 0o600, flush: true });
        await rename(temp, this.#path);
        if (process.platform !== "win32") {
          const fd = await open(dir, "r");
          try { await fd.sync(); } finally { await fd.close(); }
        }
      } finally { await rm(temp, { force: true }); }
    });
    this.#tail = save.catch(() => undefined);
    return save;
  }
}

// O(new facts) after the initial session replay. Stale tickets can only cause extra inspection.
function activity(id: string, seed: readonly SessionEventEnvelopeV1[]) {
  const pending = new Set<string>();
  let running: string | undefined;
  let operationKey: string | undefined;
  let stopped: string | undefined;
  const state = {
    seq: -1,
    busy: () => !!running || !!pending.size,
    apply(event: SessionEventEnvelopeV1) {
      const d = fields(event.data);
      state.seq = event.seq;
      if (event.type === "agent/inbox/spliced") {
        const key = "letter:" + d.messageId;
        if (d.operation === "enqueue" && isInboxSource(d.source) && INBOX_WAKE_SOURCES.includes(d.source)) { pending.add(key); return true; }
        if (d.operation !== "enqueue") pending.delete(key);
      }
      if (event.type === "background/task" || event.type === "permission/asked" || event.type === "permission/decided") {
        const key = event.type === "background/task" ? "job:" + d.taskId : "approval:" + d.requestId;
        if (d.op === "start" || event.type === "permission/asked") { pending.add(key); return true; }
        pending.delete(key);
      }
      if (d.sessionId !== id) return false;
      const key = "task:" + d.taskId;
      if (event.type === TASK_EVENT) {
        if (d.op === "accept" || d.op === "restart") {
          if (d.op === "restart") running = undefined;
          pending.add(key); return true;
        }
        // The single operation slot stays pending until finish or durable recovery.
        if (d.op === "operation-start") operationKey = key;
        if (d.op === "operation-finish") operationKey = undefined;
        if (d.op === "claim" || d.op === "cancel" || d.op === "operation-finish") pending.delete(key);
        if (d.op === "stop") { stopped = String(d.runId); pending.delete(key); }
      }
      if (event.type === RUN_EVENT) {
        if (d.op === "start") { running = String(d.runId); return true; }
        if (d.outcome !== "interrupted" || stopped === running) running = undefined;
      }
      if (event.type === QUEUE_EVENT && d.op === "recover") {
        if (operationKey) pending.delete(operationKey);
        operationKey = undefined;
        if (stopped === running) running = undefined;
      }
      return false;
    },
  };
  for (const event of seed) state.apply(event);
  return state;
}
