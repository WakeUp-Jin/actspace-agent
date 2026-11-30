import { Context, type Plugin } from "@deepseek-ai/cordis";
import { EntryTree, type EntryOptions } from "@deepseek-ai/cordis-plugin-loader";
import { toCordisBehavior } from "./behavior-loader.js";
import { entryId } from "./identity.js";
import type { CordisContext } from "./cordis-types.js";
import type { HarnessMountObserver, HarnessMountPluginInfo, HarnessPluginObservation } from "./harness-observer.js";

export interface IsolatedCordisEntry {
  readonly id: string;
  readonly module: unknown;
  readonly config: unknown;
  readonly provides: readonly string[];
  readonly injects: readonly string[];
  /**
   * Services the entry uses when present. Provided ones are injected (so they start first and restart the entry);
   * absent ones are isolated so `ctx.get` returns undefined instead of reaching a same-named Host service.
   */
  readonly optionalInjects?: readonly string[];
  /** Opaque provenance label handed to the observer, if any. */
  readonly origin?: string;
}
export interface IsolatedCordisTreeChange {
  readonly id: string;
  /** The new entry. Absent means unload `id`. An `id` that is not mounted yet is added. */
  readonly next?: IsolatedCordisEntry;
}
export interface IsolatedCordisTree {
  readonly context: CordisContext;
  getService<T>(name: string): T | undefined;
  /**
   * Replace, add or remove entries in the mounted tree. Unchanged entries keep running.
   * Any failure restores every entry of this call to its previous plugin and rethrows.
   * Calls must not overlap; callers serialize them.
   */
  replace(changes: readonly IsolatedCordisTreeChange[]): Promise<void>;
  dispose(): Promise<void>;
}
class MemoryTree extends EntryTree {
  constructor(ctx: Context, readonly modules: ReadonlyMap<string, Plugin>) {
    const entry = ctx.fiber.entry;
    const previousTree = entry?.subtree;
    const previousGroup = entry?.subgroup;
    super(ctx);
    if (entry) { entry.subtree = previousTree; entry.subgroup = previousGroup; }
  }
  write(): void {}
  override import(name: string): Plugin | undefined {
    return this.modules.get(name) ?? (name === "cordis:group" ? this.ctx.loader.builtins.group : undefined);
  }
}

type MountPlan = {
  readonly provided: ReadonlySet<string>;
  readonly isolate: Record<string, true>;
  readonly rows: EntryOptions[];
  readonly modules: ReadonlyMap<string, Plugin>;
  readonly names: ReadonlyMap<string, string>;
  readonly injects: ReadonlyMap<string, readonly string[]>;
};

/** Mount an independent Loader tree under one existing Host, without mutating its base URL. */
export async function mountIsolatedCordisTree(options: {
  readonly parent: CordisContext;
  readonly entries: readonly IsolatedCordisEntry[];
  readonly sharedServices: readonly string[];
  readonly decorate?: (context: CordisContext) => CordisContext;
  /** Optional observation port; absent means the plugins are mounted untouched. */
  readonly observer?: HarnessMountObserver;
}): Promise<IsolatedCordisTree> {
  const parent = options.parent as Context;
  const modules = new Map<string, Plugin>();
  let revision = 0;
  /**
   * Validate `entries` and build loader rows. Entries in `keep` whose inject list is unchanged reuse
   * their loaded module name, so the loader leaves them running; every other entry gets a fresh name.
   */
  const plan = (entries: readonly IsolatedCordisEntry[], previous?: MountPlan, changed: ReadonlySet<string> = new Set()): MountPlan => {
    const provided = new Set<string>();
    for (const entry of entries) for (const name of entry.provides) {
      if (provided.has(name) || options.sharedServices.includes(name)) throw new Error(`Conflicting Harness provider: ${name}`);
      provided.add(name);
    }
    for (const entry of entries) for (const name of entry.optionalInjects ?? []) {
      if (entry.injects.includes(name)) throw new Error(`Harness dependency is both required and optional: ${entry.id}/${name}`);
    }
    for (const entry of entries) for (const name of entry.injects) {
      if (!provided.has(name) && !options.sharedServices.includes(name)) throw new Error(`Undeclared Harness dependency: ${entry.id}/${name}`);
      if (!provided.has(name) && parent.get(name) === undefined) throw new Error(`Missing Host service: ${name}`);
    }
    const available = (name: string) => provided.has(name) || (options.sharedServices.includes(name) && parent.get(name) !== undefined);
    const absentOptional = new Set<string>();
    for (const entry of entries) for (const name of entry.optionalInjects ?? []) {
      if (!available(name)) absentOptional.add(name);
    }
    const infos: readonly HarnessMountPluginInfo[] | undefined = options.observer
      ? entries.map(entry => Object.freeze({ id: entry.id, provides: entry.provides, injects: entry.injects, optionalInjects: entry.optionalInjects ?? [], ...(entry.origin === undefined ? {} : { origin: entry.origin }) }))
      : undefined;
    const planned = new Map<string, Plugin>();
    const names = new Map<string, string>();
    const injects = new Map<string, readonly string[]>();
    const seen = new Set<string>();
    const rows: EntryOptions[] = entries.map(entry => {
      entryId(entry.id);
      if (entry.id === "harness") throw new Error(`Reserved Harness entry id: ${entry.id}`);
      if (seen.has(entry.id)) throw new Error(`Duplicate Harness entry: ${entry.id}`);
      seen.add(entry.id);
      const inject = [...entry.injects, ...(entry.optionalInjects ?? []).filter(available)];
      injects.set(entry.id, inject);
      const reuse = previous?.names.get(entry.id);
      if (reuse !== undefined && !changed.has(entry.id) && sameList(previous!.injects.get(entry.id)!, inject)) {
        names.set(entry.id, reuse);
        return { ...previous!.rows.find(row => row.id === entry.id)! };
      }
      const name = revision === 0 && previous === undefined ? entry.id : `${entry.id}@${revision}`;
      names.set(entry.id, name);
      const behavior = toCordisBehavior(entry.module, entry.id) as { apply(ctx: Context, config: unknown): unknown; inject?: unknown };
      // Manifest injection is authoritative. Do not permit a module to reach a hidden Host service.
      const declared = behavior.inject;
      const declaredNames = Array.isArray(declared) ? declared : declared && typeof declared === "object" ? Object.keys(declared) : [];
      if (declaredNames.some(name => !entry.injects.includes(String(name)) && !entry.optionalInjects?.includes(String(name)))) throw new Error(`Behavior injection differs from manifest: ${entry.id}`);
      const observation = options.observer?.observePlugin(infos!.find(info => info.id === entry.id)!, infos!);
      const guard = (ctx: Context) => ctx.extend({ provide: (service: string, value?: unknown) => {
        if (!entry.provides.includes(service)) throw new Error(`Undeclared Harness service: ${entry.id}/${service}`);
        return ctx.provide(service, value);
      } });
      planned.set(name, { name: entry.id, inject, apply: observation === undefined
        ? (ctx: Context, config: unknown) => behavior.apply(guard(ctx), config)
        : (ctx: Context, config: unknown) => {
          const guarded = guard(ctx);
          return runObserved(observation, () => behavior.apply((observation.wrapContext?.(guarded as CordisContext) ?? guarded) as Context, config));
        } } as Plugin);
      return { id: entry.id, name, config: structuredClone(entry.config), inject };
    });
    revision += 1;
    return {
      provided,
      isolate: Object.fromEntries([...provided, ...absentOptional].map(name => [name, true as const])),
      rows,
      modules: planned,
      names,
      injects,
    };
  };
  let current = plan(options.entries);
  let entries = [...options.entries];
  for (const [name, plugin] of current.modules) modules.set(name, plugin);
  const ownership = Symbol("harness-tree");
  const token = {};
  let tree!: MemoryTree;
  const owner = parent.plugin({ inject: ["loader"], apply: (inner: Context) => {
    const decorated = (options.decorate?.(inner as CordisContext) ?? inner) as Context;
    tree = new MemoryTree(decorated.extend({ [ownership]: token }), modules);
  } });
  await owner;
  if (!tree) { await owner.dispose(); throw new Error("Harness owner did not activate"); }
  let disposal: Promise<void> | undefined;
  const dispose = (): Promise<void> => disposal ??= (async () => {
    const logged: unknown[] = [];
    // Cordis logs teardown exceptions instead of rejecting Fiber.dispose(). Capture only this tree.
    const removeExporter = parent.logger.exporter({ export(message) {
      const fiber = message.fiber?.deref();
      if (message.type === "error" && fiber && Reflect.get(fiber.ctx, ownership) === token) logged.push(message.args[0]);
    } });
    const results = await Promise.allSettled([...tree.entries()].reverse().map(entry => entry.fiber?.dispose()));
    const ownerResult = await Promise.allSettled([owner.dispose()]);
    removeExporter();
    const errors = [...results, ...ownerResult].filter((result): result is PromiseRejectedResult => result.status === "rejected").map(result => result.reason);
    errors.push(...logged);
    if (errors.length) throw new AggregateError(errors, "Harness tree cleanup failed");
  })();
  const groupRow = (next: MountPlan): EntryOptions => ({ id: "harness", name: "cordis:group", group: true, isolate: next.isolate, config: next.rows });
  /** Every entry is active, provides what it declared, and no service escapes the group. */
  const verify = (next: MountPlan, declared: readonly IsolatedCordisEntry[]) => {
    for (const entry of tree.entries()) {
      if (entry.fiber?.state !== 2) throw new Error(`Harness entry not active: ${entry.id}`);
      if (entry.options.id === "harness") continue;
      const declaration = declared.find(row => row.id === entry.options.id)!;
      for (const name of declaration.provides) if (entry.ctx.get(name) === undefined) throw new Error(`Harness service missing: ${entry.id}/${name}`);
    }
    const group = tree.resolve("harness").subgroup;
    if (!group) throw new Error("Harness group did not activate");
    for (const impl of Object.getOwnPropertySymbols(parent.reflect.store).map(key => parent.reflect.store[key])) {
      if (!impl?.fiber) continue;
      const owned = Reflect.get(impl.fiber.ctx, ownership) === token;
      if (owned && !next.provided.has(impl.name)) throw new Error(`Undeclared Harness service: ${impl.name}`);
      if (owned && parent[Context.isolate][impl.name] === group.ctx[Context.isolate][impl.name]) throw new Error(`Harness service leaked: ${impl.name}`);
    }
    return group;
  };
  const replace = async (changes: readonly IsolatedCordisTreeChange[]): Promise<void> => {
    if (disposal) throw new Error("Harness tree is disposed");
    const changed = new Set<string>();
    let nextEntries = [...entries];
    for (const change of changes) {
      if (changed.has(change.id)) throw new Error(`Duplicate Harness change: ${change.id}`);
      changed.add(change.id);
      if (change.next && change.next.id !== change.id) throw new Error(`Harness change id mismatch: ${change.id}/${change.next.id}`);
      const index = nextEntries.findIndex(entry => entry.id === change.id);
      if (!change.next) {
        if (index < 0) throw new Error(`Harness entry not mounted: ${change.id}`);
        nextEntries = nextEntries.filter(entry => entry.id !== change.id);
      } else if (index < 0) nextEntries = [...nextEntries, change.next];
      else nextEntries = nextEntries.map(entry => entry.id === change.id ? change.next! : entry);
    }
    const next = plan(nextEntries, current, changed);
    for (const [name, plugin] of next.modules) modules.set(name, plugin);
    try {
      await tree.root.update([groupRow(next)]);
      await tree.await();
      verify(next, nextEntries);
    } catch (error) {
      for (const name of next.modules.keys()) modules.delete(name);
      // The loader already restored the previous plugins when an entry failed to start; this
      // covers failures it cannot see (a missing service, a leak) by mounting the previous rows again.
      try {
        await tree.root.update([groupRow(current)]);
        await tree.await();
        verify(current, entries);
      } catch (rollback) {
        throw new AggregateError([error, rollback], "Harness replacement and rollback failed");
      }
      throw error;
    }
    for (const [id, name] of current.names) if (next.names.get(id) !== name) modules.delete(name);
    current = { ...next, modules: new Map([...next.names.values()].map(name => [name, modules.get(name)!])) };
    entries = nextEntries;
  };
  try {
    await tree.root.update([groupRow(current)]);
    await tree.await();
    const group = verify(current, entries);
    return Object.freeze({ context: group.ctx as CordisContext, getService: <T>(name: string): T | undefined => current.provided.has(name) ? group.ctx.get(name) as T : undefined, replace, dispose });
  } catch (error) {
    try { await dispose(); } catch (cleanup) { throw new AggregateError([error, cleanup], "Harness activation and cleanup failed"); }
    throw error;
  }
}

function sameList(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

/** Runs one plugin `apply` and reports its outcome; the original return value or error is passed through unchanged. */
function runObserved(observation: HarnessPluginObservation, run: () => unknown): unknown {
  const started = performance.now();
  const end = (ok: boolean, error?: unknown) => { try { observation.onApplyEnd?.({ ok, ...(ok ? {} : { error }), ms: performance.now() - started }); } catch { /* observers never affect mounting */ } };
  try { observation.onApplyStart?.(); } catch { /* ignored */ }
  let result: unknown;
  try { result = run(); }
  catch (error) { end(false, error); throw error; }
  if (result instanceof Promise) return result.then(value => { end(true); return value; }, error => { end(false, error); throw error; });
  end(true);
  return result;
}
