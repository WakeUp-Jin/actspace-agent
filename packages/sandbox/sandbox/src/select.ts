import type { BackendProbe, CapabilityLevels, SandboxBackend, SandboxCapability, SandboxTool } from "./types.js";

export type BackendSelection =
  | { readonly ok: true; readonly backend: SandboxBackend; readonly version: string; readonly capabilities: CapabilityLevels }
  | { readonly ok: false; readonly reasons: readonly string[] };

const PROBE_COOLDOWN_MS = 60_000;

/** Ordered by priority; a backend qualifies only when every required capability is `full`. */
export class BackendRegistry {
  readonly #backends: SandboxBackend[] = [];
  readonly #probes = new Map<SandboxBackend, { result: Promise<BackendProbe>; retryAt: number }>();

  register(backend: SandboxBackend): () => void {
    if (this.#backends.some(item => item.id === backend.id)) throw new Error(`Sandbox backend already registered: ${backend.id}`);
    this.#backends.push(backend);
    this.#backends.sort((a, b) => b.priority - a.priority || a.id.localeCompare(b.id));
    let registered = true;
    return () => {
      if (!registered) return;
      registered = false;
      this.#backends.splice(this.#backends.indexOf(backend), 1);
      this.#probes.delete(backend);
    };
  }

  async select(required: readonly SandboxCapability[], tool?: SandboxTool): Promise<BackendSelection> {
    if (this.#backends.length === 0) return { ok: false, reasons: ["No sandbox backend is registered."] };
    const reasons: string[] = [];
    for (const backend of [...this.#backends]) {
      if (tool !== undefined && backend.tools && !backend.tools.includes(tool)) {
        reasons.push(`${backend.id}: does not support ${tool}.`);
        continue;
      }
      const probe = await this.#probe(backend);
      if (!probe.available) { reasons.push(`${backend.id}: ${probe.reason}`); continue; }
      const missing = required.filter(capability => probe.capabilities[capability] !== "full");
      if (missing.length) { reasons.push(`${backend.id} ${probe.version}: ${missing.map(capability => `${capability}=${probe.capabilities[capability] ?? "unsupported"}`).join(", ")}`); continue; }
      return { ok: true, backend, version: probe.version, capabilities: probe.capabilities };
    }
    return { ok: false, reasons };
  }

  #probe(backend: SandboxBackend): Promise<BackendProbe> {
    const cached = this.#probes.get(backend);
    if (cached && Date.now() < cached.retryAt) return cached.result;

    // One entry per registered backend. Start the cooldown at failure, never while probing.
    const result = Promise.resolve().then(() => backend.probe()).catch((error: unknown) => ({
      available: false as const, reason: `probe failed: ${error instanceof Error ? error.message : String(error)}`,
    }));
    const entry = { result, retryAt: Infinity };
    this.#probes.set(backend, entry);
    void result.then(probe => {
      if (!probe.available) entry.retryAt = Date.now() + PROBE_COOLDOWN_MS;
    });
    return result;
  }
}
