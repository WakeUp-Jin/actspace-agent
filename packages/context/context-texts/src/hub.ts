import type { ContextTextBundle, ContextTextRegistration, ContextTextsOptions, ContextTextsService, ContextTextsView } from "./types.js";
import { isContextTextId } from "./files.js";
import { checkLimit, copy, defaultView } from "./view.js";

export { CONTEXT_TEXTS_HOST_PORT_ID } from "./ids.js";
/** The Harness that owns the base session and the Host's own text reads (Host code has no session, so it reads this one). */
export const BASE_HARNESS_ID = "main" as const;
/** Owner tag of defaults the Host registers for everyone (notices, background-task and subagent texts). */
const HOST_OWNER = "host" as const;

/** What one viewer sees: defaults from these owners, the newest context-file batch from `batchOwner`. */
export type ContextTextViewer = {
  /** Owners whose default texts are visible. */
  readonly defaultOwners: readonly string[];
  /** Owner tag written on defaults registered through this viewer. */
  readonly defaultOwner: string;
  /** Owner of the context-file batches this viewer registers and reads. */
  readonly batchOwner: string;
};

function harnessViewer(harnessId: string): ContextTextViewer {
  if (typeof harnessId !== "string" || harnessId.length === 0 || harnessId === HOST_OWNER) throw new Error(`Invalid Harness id for context texts: ${String(harnessId)}`);
  return { defaultOwners: [HOST_OWNER, harnessId], defaultOwner: harnessId, batchOwner: harnessId };
}

type DefaultRecord = { readonly seq: number; readonly owner: string; readonly entry: ContextTextRegistration };
type BatchRecord = { readonly seq: number; readonly owner: string; readonly bundles: readonly ContextTextBundle[]; readonly options: ContextTextsOptions };

/** One live handle on the hub; the hub tells it when something it can see changed. */
export interface HubAttachment {
  readonly viewer: ContextTextViewer;
  readonly changed: () => void;
}

/**
 * Registrations of every Harness, kept apart by owner. Texts a Harness registers are visible to that Harness
 * (and, for `main`, to the Host); texts the Host registers are visible to all. Within what a viewer sees, the
 * latest registration of an id wins, and the latest context-file batch of the viewer's own Harness wins.
 * Registration changes are cold paths; every handle keeps a prebuilt view for reads.
 */
export class ContextTextHub {
  readonly #defaults = new Map<string, Map<symbol, DefaultRecord>>();
  readonly #batches = new Map<symbol, BatchRecord>();
  readonly #attachments = new Set<HubAttachment>();
  #seq = 0;

  /** A handle for one Harness: its own defaults and batches on top of the Host's defaults. */
  harness(harnessId: string): ContextTextsHandle {
    return new ContextTextsHandle(this, harnessViewer(harnessId));
  }

  /** A point-in-time read-only view, with no handle, registrations or subscriptions to dispose. */
  view(harnessId: string): ContextTextsView {
    const viewer = harnessViewer(harnessId);
    const batch = this.batchFor(viewer);
    return defaultView(this.defaultsFor(viewer), batch?.bundles ?? [], batch?.options ?? {}, 0);
  }

  /** The Host's view: its own defaults plus the base Harness's (Host code has no session, so it reads the `main` Harness). */
  host(): ContextTextsHandle {
    return new ContextTextsHandle(this, { defaultOwners: [HOST_OWNER, BASE_HARNESS_ID], defaultOwner: HOST_OWNER, batchOwner: BASE_HARNESS_ID });
  }

  /** A single-owner hub for code that has one registry and no Harness split (tests, tools). */
  static standalone(): ContextTextsHandle {
    return new ContextTextHub().harness(BASE_HARNESS_ID);
  }

  attach(attachment: HubAttachment): () => void {
    this.#attachments.add(attachment);
    return () => { this.#attachments.delete(attachment); };
  }

  addDefault(owner: string, input: ContextTextRegistration): () => void {
    if (!isContextTextId(input.id)) throw new Error(`Invalid context text id: ${input.id}`);
    const entry = copy(input);
    const records = this.#defaults.get(entry.id) ?? new Map<symbol, DefaultRecord>();
    const token = Symbol(entry.id);
    records.set(token, { seq: ++this.#seq, owner, entry });
    this.#defaults.set(entry.id, records);
    this.#notifyDefaults(owner);
    return () => {
      if (!records.delete(token)) return;
      if (records.size === 0 && this.#defaults.get(entry.id) === records) this.#defaults.delete(entry.id);
      this.#notifyDefaults(owner);
    };
  }

  addBatch(owner: string, bundles: readonly ContextTextBundle[], options: ContextTextsOptions): () => void {
    checkLimit(options);
    const token = Symbol("context-bundles");
    this.#batches.set(token, { seq: ++this.#seq, owner, ...copy({ bundles, options }) });
    this.#notifyBatch(owner);
    return () => { if (this.#batches.delete(token)) this.#notifyBatch(owner); };
  }

  /** The default of each id the viewer can see: the latest registration among its owners. */
  defaultsFor(viewer: ContextTextViewer): ContextTextRegistration[] {
    const result: ContextTextRegistration[] = [];
    for (const records of this.#defaults.values()) {
      let best: DefaultRecord | undefined;
      for (const record of records.values()) {
        if (viewer.defaultOwners.includes(record.owner) && (best === undefined || record.seq > best.seq)) best = record;
      }
      if (best !== undefined) result.push(best.entry);
    }
    return result;
  }

  /** The newest batch of the viewer's own Harness. */
  batchFor(viewer: ContextTextViewer): { readonly bundles: readonly ContextTextBundle[]; readonly options: ContextTextsOptions } | undefined {
    let best: BatchRecord | undefined;
    for (const record of this.#batches.values()) {
      if (record.owner === viewer.batchOwner && (best === undefined || record.seq > best.seq)) best = record;
    }
    return best;
  }

  #notifyDefaults(owner: string): void {
    for (const attachment of [...this.#attachments]) if (attachment.viewer.defaultOwners.includes(owner)) attachment.changed();
  }

  #notifyBatch(owner: string): void {
    for (const attachment of [...this.#attachments]) if (attachment.viewer.batchOwner === owner) attachment.changed();
  }
}

/**
 * One reader/writer of the hub. It is a `ContextTextsService`; a Harness copy provides it as that Harness's
 * `context.texts`, and `dispose()` withdraws everything it still has registered when the copy leaves.
 */
export class ContextTextsHandle implements ContextTextsService {
  readonly #hub: ContextTextHub;
  readonly #viewer: ContextTextViewer;
  readonly #listeners = new Set<() => void>();
  readonly #owned = new Set<() => void>();
  readonly #detach: () => void;
  #disposed = false;
  #version = 0;
  #view: ContextTextsView;
  /** The hub changed while nobody listens: the view is rebuilt by the next read, not now. */
  #stale = false;

  constructor(hub: ContextTextHub, viewer: ContextTextViewer) {
    this.#hub = hub;
    this.#viewer = viewer;
    const batch = hub.batchFor(viewer);
    this.#view = defaultView(hub.defaultsFor(viewer), batch?.bundles ?? [], batch?.options ?? {}, 0);
    this.#detach = hub.attach({ viewer, changed: () => this.#refresh() });
  }

  get harnessId(): string { return this.#viewer.batchOwner; }

  register(input: ContextTextRegistration): () => void {
    return this.#own(this.#hub.addDefault(this.#viewer.defaultOwner, input));
  }

  get: ContextTextsView["get"] = (id, variables) => this.#current().get(id, variables);
  list: ContextTextsView["list"] = prefix => this.#current().list(prefix);
  entry: ContextTextsView["entry"] = id => this.#current().entry(id);
  snapshot: ContextTextsView["snapshot"] = () => this.#current().snapshot();

  registerBundles(bundles: readonly ContextTextBundle[], options: ContextTextsOptions = {}): () => void {
    return this.#own(this.#hub.addBatch(this.#viewer.batchOwner, bundles, options));
  }

  preview(bundles: readonly ContextTextBundle[], options: ContextTextsOptions = {}): ContextTextsView {
    checkLimit(options);
    return defaultView(this.#hub.defaultsFor(this.#viewer), copy(bundles), copy({ residentLimit: this.snapshot().resident.limit, ...options }), this.#version);
  }

  subscribe(listener: () => void): () => void {
    this.#current();
    this.#listeners.add(listener);
    return () => { this.#listeners.delete(listener); };
  }

  /** Withdraw every registration still held through this handle and stop following the hub. Idempotent. */
  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#detach();
    for (const remove of [...this.#owned]) remove();
    this.#owned.clear();
    this.#listeners.clear();
  }

  #own(remove: () => void): () => void {
    if (this.#disposed) { remove(); throw new Error("Context texts handle is disposed"); }
    this.#owned.add(remove);
    return () => { this.#owned.delete(remove); remove(); };
  }

  #current(): ContextTextsView {
    if (this.#stale) { this.#stale = false; this.#refresh(true); }
    return this.#view;
  }

  /** The hub changed. With listeners the view is rebuilt and they are told now; without, the next read does it (a Harness leaving changes the hub once per text). */
  #refresh(now = false): void {
    if (this.#disposed) return;
    if (!now && this.#listeners.size === 0) { this.#stale = true; return; }
    this.#stale = false;
    const batch = this.#hub.batchFor(this.#viewer);
    const defaults = this.#hub.defaultsFor(this.#viewer);
    const next = defaultView(defaults, batch?.bundles ?? [], batch?.options ?? {}, this.#version);
    const signature = (view: ContextTextsView) => JSON.stringify({ ...view.snapshot(), entries: view.list().map(entry => view.entry(entry.id)), version: 0 });
    if (signature(next) === signature(this.#view)) return;
    this.#view = defaultView(defaults, batch?.bundles ?? [], batch?.options ?? {}, ++this.#version);
    for (const listener of this.#listeners) {
      try { listener(); } catch { /* A subscriber cannot break the registry's lifecycle. */ }
    }
  }
}

/** What the Host publishes under `CONTEXT_TEXTS_HOST_PORT_ID`. */
export interface ContextTextsHostPort {
  /** A handle for one Harness copy of `context-texts`. */
  readonly harness: (harnessId: string) => ContextTextsHandle;
  /** The handle the Host row provides as `context.texts` to Host code. */
  readonly host: () => ContextTextsHandle;
  /** Read the same defaults and batch as this Harness, without acquiring a live handle. The caller checks that the Harness is loaded. */
  readonly view: (harnessId: string) => ContextTextsView;
}

export function createContextTextsHostPort(hub: ContextTextHub = new ContextTextHub()): ContextTextsHostPort {
  return Object.freeze({ harness: (harnessId: string) => hub.harness(harnessId), host: () => hub.host(), view: (harnessId: string) => hub.view(harnessId) });
}
