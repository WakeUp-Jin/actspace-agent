import { safeStorage } from "electron";
import { mkdir, open, readFile, rename, rm } from "node:fs/promises";
import { dirname } from "node:path";
import { randomUUID } from "node:crypto";
import { abortable } from "./pairing";
/** Main process only. A missing platform keyring never falls back to plaintext. */
export class HostCredentials {
  #tail: Promise<unknown> = Promise.resolve();
  constructor(private readonly path: string) {}
  async #available() {
    if (!(await safeStorage.isAsyncEncryptionAvailable()) || (process.platform === "linux" && safeStorage.getSelectedStorageBackend() === "basic_text")) throw new Error("System credential encryption is unavailable");
  }
  async #read(): Promise<Record<string, string>> {
    try {
      const value: unknown = JSON.parse(await readFile(this.path, "utf8"));
      if (!value || typeof value !== "object" || Array.isArray(value) || Object.values(value).some(item => typeof item !== "string")) throw new Error("Invalid Host credential store");
      return value as Record<string, string>;
    } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return {}; throw error; }
  }
  async get(hostId: string): Promise<string | undefined> {
    await this.#available(); await this.#tail; const value = (await this.#read())[hostId];
    if (value === undefined) return undefined;
    const decrypted = await safeStorage.decryptStringAsync(Buffer.from(value, "base64"));
    // The OS key was rotated: persist the token under the new key so later reads do not depend on the old one.
    if (decrypted.shouldReEncrypt) await this.set(hostId, decrypted.result).catch(() => undefined);
    return decrypted.result;
  }
  async prepare(token: string, signal?: AbortSignal): Promise<string> {
    signal?.throwIfAborted();
    await abortable(this.#available(), signal);
    signal?.throwIfAborted();
    return (await abortable(safeStorage.encryptStringAsync(token), signal)).toString("base64");
  }
  set(hostId: string, token: string | undefined): Promise<void> {
    return this.#write(hostId, async () => token === undefined ? undefined : await this.prepare(token));
  }
  /** Only encrypted bytes reach the serialized file writer; deletion needs no OS authorization. */
  commit(hostId: string, encrypted: string | undefined, signal?: AbortSignal, committed?: () => void): Promise<void> {
    return this.#write(hostId, async () => encrypted, signal, committed);
  }
  #write(hostId: string, prepare: () => Promise<string | undefined>, signal?: AbortSignal, committed?: () => void): Promise<void> {
    const previous = this.#tail;
    const next = abortable(previous, signal).then(async () => {
      signal?.throwIfAborted();
      const encrypted = await prepare();
      const values = await this.#read();
      if (encrypted === undefined) delete values[hostId]; else Object.defineProperty(values, hostId, { value: encrypted, enumerable: true, configurable: true });
      await mkdir(dirname(this.path), { recursive: true, mode: 0o700 });
      const temporary = `${this.path}.${randomUUID()}.tmp`;
      try {
        const file = await open(temporary, "wx", 0o600);
        try { await file.writeFile(JSON.stringify(values)); await file.sync(); } finally { await file.close(); }
        signal?.throwIfAborted();
        await rename(temporary, this.path);
        committed?.();
        const directory = await open(dirname(this.path), "r");
        try { await directory.sync(); } finally { await directory.close(); }
      } finally { await rm(temporary, { force: true }); }
    });
    this.#tail = Promise.all([previous.catch(() => undefined), next.catch(() => undefined)]).then(() => undefined); return next;
  }
}
