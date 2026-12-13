import { timingSafeEqual, createHash, randomBytes, randomInt, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { HostError, HostRequestError, normalizePairCode, PAIR_CODE_ALPHABET, PAIR_CODE_LENGTH, PAIR_CODE_MAX_WRONG_ATTEMPTS, PAIR_CODE_TTL_MS } from "@actspace/shared/host-protocol";
import { SerialGate, writeDurableJson } from "./storage.js";
export interface Device { serviceHostId?: string; id: string; name: string; tokenHash: string; createdAt: number; lastUsedAt: number; revoked: boolean }
interface AuthState { schemaVersion: 1; hostId: string; devices: Device[]; codes: { hash: string; expiresAt: number; /** 这个码存活期间别人输错的次数，到 PAIR_CODE_MAX_WRONG_ATTEMPTS 就作废。 */ failures?: number }[] }
const hash = (value: string) => createHash("sha256").update(value).digest("hex");
/** Owned by the single Host writer. Secrets never enter list/describe or logs. */
export class HostAuth {
  readonly #gate = new SerialGate();
  readonly #attempts = new Map<string, { minute: number; count: number }>();
  readonly #revocations = new Set<(deviceId: string) => void>();
  #state!: AuthState;
  #failure: unknown;
  constructor(private readonly root: string, private readonly now = Date.now, private readonly assertOwned: () => Promise<void> = async () => {}) {}
  get hostId() { return this.#state.hostId; }
  async open(): Promise<void> {
    try { this.#state = JSON.parse(await readFile(join(this.root, "devices.json"), "utf8")); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      this.#state = { schemaVersion: 1, hostId: randomUUID(), devices: [], codes: [] };
      await this.#persist(this.#state);
    }
    const state = this.#state;
    if (state.schemaVersion !== 1 || typeof state.hostId !== "string" || !Array.isArray(state.devices) || !Array.isArray(state.codes)
      || state.devices.some(d => (d.serviceHostId !== undefined && !validService(d.serviceHostId, state.hostId)) || typeof d.id !== "string" || typeof d.name !== "string" || !/^[a-f0-9]{64}$/.test(d.tokenHash) || typeof d.revoked !== "boolean" || !Number.isFinite(d.createdAt) || !Number.isFinite(d.lastUsedAt))
      || state.codes.some(c => !/^[a-f0-9]{64}$/.test(c.hash) || !Number.isFinite(c.expiresAt))) throw new Error("Invalid Host device store");
  }
  async createPairCode(): Promise<{ code: string; expiresAt: number }> {
    return this.#gate.run(async () => {
      this.#assertHealthy();
      const code = Array.from({ length: PAIR_CODE_LENGTH }, () => PAIR_CODE_ALPHABET[randomInt(PAIR_CODE_ALPHABET.length)]).join(""), expiresAt = this.now() + PAIR_CODE_TTL_MS;
      const next = structuredClone(this.#state);
      next.codes = next.codes.filter(c => c.expiresAt > this.now());
      if (next.codes.length >= 20) throw new HostError("LIMIT_EXCEEDED", "Too many active pairing codes");
      next.codes.push({ hash: hash(code), expiresAt }); await this.#persist(next);
      return { code, expiresAt };
    });
  }
  async pair(code: string, name: string, source: string, serviceHostId?: string) {
    if (serviceHostId !== undefined && !validService(serviceHostId, this.hostId))
      throw new HostRequestError("Invalid service identity");
    this.#limit(source);
    return this.#gate.run(async () => {
      this.#assertHealthy();
      const next = structuredClone(this.#state), normalized = normalizePairCode(code);
      const index = normalized === null ? -1 : next.codes.findIndex(c => c.hash === hash(normalized) && c.expiresAt > this.now());
      if (index < 0) {
        // 一次输错：所有还有效的码各记一笔，记满就作废。配对码存的是哈希，没法知道对方想猜的是哪一个，所以同时计。
        const active = next.codes.filter(c => c.expiresAt > this.now());
        if (active.length) {
          for (const entry of active) entry.failures = (entry.failures ?? 0) + 1;
          next.codes = next.codes.filter(c => c.expiresAt > this.now() && (c.failures ?? 0) < PAIR_CODE_MAX_WRONG_ATTEMPTS);
          await this.#persist(next);
        }
        throw new HostError("UNAUTHENTICATED", "Pairing code is invalid or expired");
      }
      if (!name.trim() || name.length > 128) throw new HostRequestError("Invalid device name");
      const token = randomBytes(32).toString("hex"), id = randomUUID();
      next.codes.splice(index, 1);
      // An offline removal cannot notify this end. Re-pairing the same service
      // retires its previous generation atomically with issuing the new one.
      const retired = serviceHostId ? next.devices.filter(d => !d.revoked && d.serviceHostId === serviceHostId) : [];
      for (const old of retired) old.revoked = true;
      next.devices.push({ id, ...(serviceHostId ? { serviceHostId } : {}), name: name.trim(), tokenHash: hash(token), createdAt: this.now(), lastUsedAt: this.now(), revoked: false });
      await this.#persist(next);
      for (const old of retired) this.#notifyRevoke(old.id);
      return { hostId: next.hostId, deviceId: id, token };
    });
  }
  matchesToken(value: string, expected: string): boolean {
    return timingSafeEqual(Buffer.from(hash(value)), Buffer.from(hash(expected)));
  }
  authenticate(token: string, serviceHostId?: string): string {
    this.#assertHealthy();
    const device = this.#state.devices.find(d => d.tokenHash === hash(token));
    if (!device || device.serviceHostId !== serviceHostId) throw new HostError("UNAUTHENTICATED", "Invalid device credential");
    this.assertDevice(device.id); return device.id;
  }
  async touch(id: string): Promise<void> {
    await this.#gate.run(async () => {
      this.assertDevice(id); const next = structuredClone(this.#state);
      next.devices.find(device => device.id === id)!.lastUsedAt = this.now(); await this.#persist(next);
    });
  }
  assertDevice(id: string): void {
    this.#assertHealthy();
    const device = this.#state.devices.find(d => d.id === id);
    if (!device || device.revoked) throw new HostError("REVOKED", "Device access was revoked");
  }
  list() { return this.#state.devices.map(({ tokenHash: _secret, ...device }) => ({ ...device })); }
  onRevoke(listener: (id: string) => void) { this.#revocations.add(listener); return () => { this.#revocations.delete(listener); }; }
  async revoke(id: string): Promise<void> {
    await this.#gate.run(async () => {
      this.#assertHealthy();
      const next = structuredClone(this.#state), device = next.devices.find(d => d.id === id);
      if (!device) throw new HostError("NOT_FOUND", "Device not found");
      device.revoked = true; await this.#persist(next);
      this.#notifyRevoke(id);
    });
  }
  #notifyRevoke(id: string) {
    for (const listener of this.#revocations) { try { listener(id); } catch { /* observer */ } }
  }
  #limit(source: string) {
    const minute = Math.floor(this.now() / 60_000);
    for (const [key, item] of this.#attempts) if (item.minute !== minute) this.#attempts.delete(key);
    for (const [key, limit] of [["all", 30], [`source:${source}`, 5]] as const) {
      const item = this.#attempts.get(key) ?? { minute, count: 0 };
      this.#attempts.set(key, item);
      if (++item.count > limit) throw new HostError("LIMIT_EXCEEDED", "Pairing rate limit exceeded", true);
    }
  }
  #assertHealthy() { if (this.#failure) throw new HostError("RECOVERY_BLOCKED", "Device storage failed; restart required"); }
  async #persist(next: AuthState) {
    try { await this.assertOwned(); await writeDurableJson(join(this.root, "devices.json"), next); this.#state = next; }
    catch (error) { this.#failure = error; throw error; }
  }
}

function validService(id: string, local: string) {
  return typeof id === "string" && /^[a-zA-Z0-9_.:-]{1,128}$/.test(id) && id !== local;
}
