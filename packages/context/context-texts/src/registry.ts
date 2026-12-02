import {
  DEFAULT_CONTEXT_RESIDENT_LIMIT, type ContextTextBundle, type ContextTextEntryDetail, type ContextTextRegistration,
  type ContextTextsOptions, type ContextTextsService, type ContextTextsView,
} from "./types.js";
import { contextTextDigest, isContextTextId } from "./files.js";
import { renderContextTemplate } from "./templates.js";

type Batch = { readonly bundles: readonly ContextTextBundle[]; readonly options: ContextTextsOptions };

/** Registration changes are cold paths; reads never scan other entries or any Session history. */
export class ContextTextRegistry implements ContextTextsService {
  readonly #registrations = new Map<string, Map<symbol, ContextTextRegistration>>();
  readonly #batches = new Map<symbol, Batch>();
  readonly #listeners = new Set<() => void>();
  #version = 0;
  #view: ContextTextsView = defaultView([], [], {}, 0);

  register(input: ContextTextRegistration): () => void {
    if (!isContextTextId(input.id)) throw new Error(`Invalid context text id: ${input.id}`);
    const entry = copy(input);
    const registrations = this.#registrations.get(entry.id) ?? new Map();
    const token = Symbol(entry.id);
    registrations.set(token, entry);
    this.#registrations.set(entry.id, registrations);
    this.#refresh();
    return () => {
      if (!registrations.delete(token)) return;
      if (registrations.size === 0) this.#registrations.delete(entry.id);
      this.#refresh();
    };
  }

  get: ContextTextsView["get"] = (id, variables) => this.#view.get(id, variables);
  list: ContextTextsView["list"] = prefix => this.#view.list(prefix);
  entry: ContextTextsView["entry"] = id => this.#view.entry(id);
  snapshot: ContextTextsView["snapshot"] = () => this.#view.snapshot();

  registerBundles(bundles: readonly ContextTextBundle[], options: ContextTextsOptions = {}): () => void {
    checkLimit(options);
    const token = Symbol("context-bundles");
    this.#batches.set(token, copy({ bundles, options }));
    this.#refresh();
    return () => { if (this.#batches.delete(token)) this.#refresh(); };
  }

  preview(bundles: readonly ContextTextBundle[], options: ContextTextsOptions = {}): ContextTextsView {
    checkLimit(options);
    return defaultView(this.#defaults(), copy(bundles), copy({ residentLimit: this.snapshot().resident.limit, ...options }), this.#version);
  }

  subscribe(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => { this.#listeners.delete(listener); };
  }

  #defaults(): ContextTextRegistration[] {
    return [...this.#registrations.values()].map(registrations => [...registrations.values()].at(-1)!);
  }

  #refresh(): void {
    const batch = [...this.#batches.values()].at(-1);
    const next = defaultView(this.#defaults(), batch?.bundles ?? [], batch?.options ?? {}, this.#version);
    const signature = (view: ContextTextsView) => JSON.stringify({ ...view.snapshot(), entries: view.list().map(entry => view.entry(entry.id)), version: 0 });
    if (signature(next) === signature(this.#view)) return;
    this.#view = defaultView(this.#defaults(), batch?.bundles ?? [], batch?.options ?? {}, ++this.#version);
    for (const listener of this.#listeners) {
      try { listener(); } catch { /* A subscriber cannot break the registry's lifecycle. */ }
    }
  }
}

/** Both live state and previews use this builder. Bundle merging is implemented by B. */
function defaultView(defaults: readonly ContextTextRegistration[], bundles: readonly ContextTextBundle[], options: ContextTextsOptions, version: number): ContextTextsView {
  const details = new Map<string, ContextTextEntryDetail>();
  for (const entry of [...defaults].sort((a, b) => a.id.localeCompare(b.id))) details.set(entry.id, immutable({
    id: entry.id, owner: entry.owner, resident: entry.resident, defaultLength: entry.text.length, residentDelta: 0,
    appendedBy: [], warnings: [], defaultText: entry.text, defaultDigest: contextTextDigest(entry.text), variables: entry.variables,
    finalText: entry.text, contributions: [],
  }));
  const entries = Object.freeze([...details.values()].map(({ defaultText: _default, defaultDigest: _digest, variables: _vars, finalText: _final, contributions: _contributions, ...summary }) => Object.freeze(summary)));
  const snapshot = immutable({ version, entries, bundles, resident: { used: 0, limit: options.residentLimit ?? DEFAULT_CONTEXT_RESIDENT_LIMIT }, warnings: options.warnings ?? [] });
  return Object.freeze<ContextTextsView>({
    get: (id, variables) => {
      const entry = details.get(id);
      if (!entry) throw new Error(`Unknown context text: ${id}`);
      return entry.variables.length === 0 ? entry.finalText : renderContextTemplate(entry.finalText, variables);
    },
    list: prefix => prefix === undefined ? entries : Object.freeze(entries.filter(entry => entry.id.startsWith(prefix))),
    entry: id => details.get(id),
    snapshot: () => snapshot,
  });
}

function checkLimit(options: ContextTextsOptions): void {
  if (options.residentLimit !== undefined && (!Number.isSafeInteger(options.residentLimit) || options.residentLimit < 0)) throw new Error("Context resident limit must be a non-negative integer");
}

/** Copy once at the registration boundary; thereafter views share immutable values. */
// perf-allow: copy only when registering defaults/bundles or explicitly previewing; synchronous reads reuse the frozen view.
function copy<T>(value: T): T { return immutable(structuredClone(value)); }
function immutable<T>(value: T): T {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    for (const item of Object.values(value)) immutable(item);
    Object.freeze(value);
  }
  return value;
}
