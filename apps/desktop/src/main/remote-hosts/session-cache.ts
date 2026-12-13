import { createHash, randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { desktopPath } from "@actspace/shared";
import { hasHistoryGeneration, isRecord, type HostConnection, type HostParams, type HostResult, type SessionRef } from "@actspace/shared/host-protocol";
import type { DesktopRpc } from "../service";

type Read = "sessions.browse" | "sessions.list" | "sessions.page" | "sessions.getPreview";
type Page = HostResult<"sessions.page">;
type PendingPreview = { dir: string; history: number };
const initialGeneration = Symbol();
const digest = (value: string) => createHash("sha256").update(value).digest("hex");

// A session directory contains one generation directory, never individual pages.
// Publish the new directory before deleting the old one. After an interrupted
// cleanup only the highest generation is readable, even if it is still empty.
async function currentHistory(dir: string) {
  let current = -1; // Only an unversioned preview may exist before the first snapshot.
  try {
    for (const name of await readdir(dir)) {
      if (/^\d+$/.test(name) && Number.isSafeInteger(Number(name))) current = Math.max(current, Number(name));
    }
  } catch (error) {
    if (!(isRecord(error) && error.code === "ENOENT")) throw error;
  }
  return current;
}

/** Disposable client copies. Only a known offline peer may serve a previously read window.
 * Local reads, writes and authorization failures never consult disk. */
export class RemoteSessionCache {
  private readonly writes = new Map<string, Promise<void>>();
  private readonly unversionedPreviews = new Set<PendingPreview>();
  private readonly generations = new Map<string, symbol>();
  constructor(private readonly rpc: DesktopRpc, private readonly root: string,
    private readonly onRewrite?: (ref: SessionRef) => void) {}

  private directory(host: string) { return desktopPath(this.root, "remoteSessionCache", digest(host)); }
  private sessionDir(host: string, id: string) { return join(this.directory(host), digest(id)); }
  private enqueue<T>(host: string, job: () => Promise<T>) {
    const result = (this.writes.get(host) ?? Promise.resolve()).then(job).catch(() => {
      console.warn("Remote history cache unavailable");
      return undefined;
    });
    const pending = result.then(() => { if (this.writes.get(host) === pending) this.writes.delete(host); });
    this.writes.set(host, pending);
    return result;
  }
  generation(host: string) { return this.generations.get(host) ?? initialGeneration; }
  remove(host: string) {
    this.generations.set(host, Symbol());
    return this.enqueue(host, () => rm(this.directory(host), { recursive: true, force: true }));
  }
  private key(method: Read, params: object) {
    return digest(JSON.stringify([method, Object.entries(params).filter(([, v]) => v !== undefined).sort(([a], [b]) => a.localeCompare(b))]));
  }
  private async advance(host: string, snapshot: Page["snapshot"]) {
    const { sessionId, historyGeneration } = snapshot;
    const dir = this.sessionDir(host, sessionId);
    const prior = await currentHistory(dir);
    if (historyGeneration <= prior) return historyGeneration === prior;
    const next = join(dir, String(historyGeneration));
    if (prior === -1) {
      // The first snapshot gives existing and in-flight previews their first generation.
      try {
        await rename(join(dir, "-1"), next);
      } catch (error) {
        if (!(isRecord(error) && error.code === "ENOENT")) throw error;
        await mkdir(next, { recursive: true, mode: 0o700 });
      }
      for (const preview of this.unversionedPreviews) {
        if (preview.dir !== dir) continue;
        preview.history = historyGeneration;
        this.unversionedPreviews.delete(preview);
      }
      return true;
    }
    await mkdir(next, { recursive: true, mode: 0o700 });
    this.onRewrite?.({ hostId: host, sessionId });
    await rm(join(dir, String(prior)), { recursive: true, force: true });
    return true;
  }
  /** A tool detail or mutation also tells us when cached history has expired. */
  async track<T>(host: string, request: T | Promise<T>, snapshot: (value: T) => Page["snapshot"],
    onDiscard?: (value: T) => void) {
    const generation = this.generation(host);
    const value = await request;
    if (!host || !this.root) return value;
    try {
      if (generation !== this.generation(host)) throw new Error("主机已移除");
      const state = snapshot(value);
      if (!hasHistoryGeneration(state) || await this.enqueue(host, () => this.advance(host, state)) === false)
        throw new Error("会话历史已变更，请重新读取");
      if (generation !== this.generation(host)) throw new Error("主机已移除");
      return value;
    } catch (error) {
      onDiscard?.(value);
      throw error;
    }
  }
  private save<M extends Read>(host: string, key: string, value: HostResult<M>, preview?: PendingPreview) {
    return this.enqueue(host, async () => {
      let dir = this.directory(host);
      if (value && "snapshot" in value) {
        if (!hasHistoryGeneration(value.snapshot) || value.sessionId !== value.snapshot.sessionId ||
            !await this.advance(host, value.snapshot)) return false;
        if (!value.window) return true;
        dir = join(this.sessionDir(host, value.sessionId), String(value.snapshot.historyGeneration));
      } else if (value && "sessionId" in value) {
        const base = this.sessionDir(host, value.sessionId);
        if (!preview) return; // No usable cache at the time of the request.
        if (preview.history !== await currentHistory(base)) return false;
        dir = join(base, String(preview.history));
      }
      const file = join(dir, key + ".json"), temp = file + "." + randomUUID();
      // Sequence numbers are ordered only within the same generation and query.
      if (value && "snapshot" in value) {
        try {
          const prior = JSON.parse(await readFile(file, "utf8"));
          if (prior.host === host && prior.key === key &&
              prior.value?.snapshot?.historyGeneration === value.snapshot.historyGeneration &&
              prior.value.snapshot.throughJournalSeq > value.snapshot.throughJournalSeq) return true;
        } catch (error) {
          if (!(error instanceof SyntaxError) && !(isRecord(error) && error.code === "ENOENT")) throw error;
        }
      }
      await mkdir(dir, { recursive: true, mode: 0o700 });
      const data = JSON.stringify({ host, key, value });
      await writeFile(temp, data, { mode: 0o600, flag: "wx" });
      await rename(temp, file);
      return true;
    });
  }
  snapshot(host: string, sessionId: string, value: HostResult<"sessions.page">, generation = initialGeneration) {
    if (!host || !this.root) return;
    if (generation !== this.generation(host) || value.sessionId !== sessionId) return false;
    return this.save(host, this.key("sessions.page", { sessionId }), value);
  }
  async read<M extends Read>(method: M, params: HostParams<M>, host: string, known?: HostConnection): Promise<HostResult<M>> {
    if (!host || !this.root) return this.rpc.request(method, params, host);
    const generation = this.generation(host);
    const key = this.key(method, params);
    let failure: unknown = new Error("主机已断开");
    if (!known || known.state === "connected") {
      const preview = method === "sessions.getPreview" && "sessionId" in params
        ? this.enqueue(host, async () => {
          const dir = this.sessionDir(host, params.sessionId);
          const pending = { dir, history: await currentHistory(dir) };
          if (pending.history === -1) this.unversionedPreviews.add(pending);
          return pending;
        }) : undefined;
      try {
        let value: HostResult<M> | undefined;
        try {
          value = await this.rpc.request(method, params, host);
        } catch (error) {
          if (isRecord(error) && error.kind !== "NOT_FOUND" && error.kind !== undefined) throw error;
          failure = error;
          known = (await this.rpc.request("hosts.list", {})).find(h => h.hostId === host);
        }
        if (value !== undefined) {
          const prior = preview && await preview;
          if (generation !== this.generation(host)) throw new Error("主机已移除");
          if ("sessionId" in params && value && "sessionId" in value && value.sessionId !== params.sessionId)
            throw new Error("主机会话编号不匹配");
          if (await this.save<M>(host, key, value, prior) === false) throw new Error("会话历史已变更，请重新读取");
          if (generation !== this.generation(host)) throw new Error("主机已移除");
          return value;
        }
      } finally {
        if (preview) {
          const pending = await preview;
          if (pending) this.unversionedPreviews.delete(pending);
        }
      }
    }
    if (known?.state === "offline" || known?.state === "connecting") {
      const cached = await this.enqueue(host, async () => {
        const base = "sessionId" in params ? this.sessionDir(host, params.sessionId) : undefined;
        const history = base ? await currentHistory(base) : undefined;
        const dir = base ? join(base, String(history)) : this.directory(host);
        const entry = await readFile(join(dir, key + ".json"), "utf8").then(JSON.parse).catch(() => undefined);
        if (!entry || (method === "sessions.page" && (!hasHistoryGeneration(entry.value?.snapshot) ||
            entry.value.snapshot.historyGeneration !== history))) return;
        if (generation === this.generation(host) && entry.host === host && entry.key === key &&
            (method === "sessions.list" ? Array.isArray(entry.value) :
             method === "sessions.browse" ? Array.isArray(entry.value?.items) && Array.isArray(entry.value?.groups) :
             "sessionId" in params && entry.value?.sessionId === params.sessionId)) return entry.value;
      });
      if (cached !== undefined) return cached;
    }
    throw failure;
  }
}
