import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { desktopPath } from "@actspace/shared";
import { isRecord, type HostConnection, type HostParams, type HostResult } from "@actspace/shared/host-protocol";
import type { DesktopRpc } from "../service";

type Read = "sessions.browse" | "sessions.list" | "sessions.page" | "sessions.getPreview";
const digest = (value: string) => createHash("sha256").update(value).digest("hex");

/** Disposable client copies. Only a known offline peer may serve a previously read window.
 * Local reads, writes and authorization failures never consult disk. */
export class RemoteSessionCache {
  private readonly writes = new Map<string, Promise<void>>();
  private readonly generations = new Map<string, symbol>();
  constructor(private readonly rpc: DesktopRpc, private readonly root: string) {}

  private directory(host: string) { return desktopPath(this.root, "remoteSessionCache", digest(host)); }
  private enqueue(host: string, job: () => Promise<void>) {
    const pending = (this.writes.get(host) ?? Promise.resolve()).then(job).catch(() => {
      console.warn("Remote history cache unavailable");
    }).finally(() => { if (this.writes.get(host) === pending) this.writes.delete(host); });
    this.writes.set(host, pending);
    return pending;
  }
  remove(host: string) {
    this.generations.delete(host);
    return this.enqueue(host, () => rm(this.directory(host), { recursive: true, force: true }));
  }
  private key(method: Read, params: object) {
    return digest(JSON.stringify([method, Object.entries(params).filter(([, v]) => v !== undefined).sort(([a], [b]) => a.localeCompare(b))]));
  }
  private save(host: string, key: string, value: unknown) {
    return this.enqueue(host, async () => {
      const dir = this.directory(host), file = join(dir, key + ".json"), temp = file + "." + randomUUID();
      await mkdir(dir, { recursive: true, mode: 0o700 });
      const data = JSON.stringify({ host, key, value });
      await writeFile(temp, data, { mode: 0o600, flag: "wx" });
      await rename(temp, file);
    });
  }
  snapshot(host: string, sessionId: string, value: HostResult<"sessions.page">) {
    if (host && this.root && value.sessionId === sessionId && value.window)
      void this.save(host, this.key("sessions.page", { sessionId }), value);
  }
  async read<M extends Read>(method: M, params: HostParams<M>, host: string, known?: HostConnection): Promise<HostResult<M>> {
    if (!host || !this.root) return this.rpc.request(method, params, host);
    if (!this.generations.has(host)) this.generations.set(host, Symbol());
    const generation = this.generations.get(host);
    const key = this.key(method, params);
    let failure: unknown = new Error("主机已断开");
    if (!known || known.state === "connected") {
      try {
        const value = await this.rpc.request(method, params, host);
        if (generation !== this.generations.get(host)) throw new Error("主机已移除");
        if ("sessionId" in params && value && "sessionId" in value && value.sessionId !== params.sessionId)
          throw new Error("主机会话编号不匹配");
        await this.save(host, key, value);
        return value;
      } catch (error) {
        if (isRecord(error) && error.kind !== "NOT_FOUND" && error.kind !== undefined) throw error;
        failure = error;
        known = (await this.rpc.request("hosts.list", {})).find(h => h.hostId === host);
      }
    }
    if (known?.state === "offline" || known?.state === "connecting") {
      await this.writes.get(host);
      try {
        const entry = JSON.parse(await readFile(join(this.directory(host), key + ".json"), "utf8"));
        if (generation === this.generations.get(host) && entry.host === host && entry.key === key &&
            (method === "sessions.list" ? Array.isArray(entry.value) :
             method === "sessions.browse" ? Array.isArray(entry.value?.items) && Array.isArray(entry.value?.groups) :
             "sessionId" in params && entry.value?.sessionId === params.sessionId)) return entry.value;
      } catch { /* Deleted or unreadable cache. */ }
    }
    throw failure;
  }
}
