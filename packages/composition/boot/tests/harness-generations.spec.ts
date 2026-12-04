import { rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { createCordisRoot, type CordisRootHandle } from "@actspace/cordis-adapter";
import { HarnessGenerations } from "../src/harness-generations.js";
import { harnessFixture } from "./fixtures/harness.js";
const directories: string[] = [];
const roots: CordisRootHandle[] = [];
afterEach(async () => { for (const root of roots.splice(0)) await root.dispose(); for (const path of directories.splice(0)) await rm(path, { recursive: true, force: true }); });
async function fixture(...args: Parameters<typeof harnessFixture>) { const value = await harnessFixture(...args); directories.push(value.root); return value; }
async function setup(gate?: Promise<void>) {
  const root = await createCordisRoot(); roots.push(root);
  const disposed: string[] = [];
  await root.mount("host", ctx => ctx.provide("host", { disposed, gate }), { provides: ["host"] });
  return { manager: new HarnessGenerations(root.context), disposed, root };
}
type Reader = { read(): Promise<string>; count(): number };
it("replaces one mounted generation and rolls back a failed replacement", async () => {
  const { manager } = await setup();
  const old = await fixture("old"); const next = await fixture("new"); const broken = await fixture("broken", { failApply: true });
  manager.restore(await manager.prepare("main", 0, old.request), 1);
  await expect(manager.replaceInPlace("main", 1, broken.request)).rejects.toMatchObject({ code: "PREPARE_FAILED" });
  expect(manager.running()?.composition).toEqual(old.request.composition);
  const result = await manager.replaceInPlace("main", 1, next.request);
  const lease = manager.acquire("main");
  expect(lease.revision).toBe(2); expect(lease.generationId).toBe(result.generationId);
  expect(await lease.getService<Reader>("reader")!.read()).toBe("new:new");
  await lease.release(); await manager.close();
});
it("closes against an in-flight prepare and waits for active holders", async () => {
  let unblock!: () => void; const gate = new Promise<void>(resolve => { unblock = resolve; });
  const { manager } = await setup(gate); const old = await fixture("old"); const pending = await fixture("pending", { gate: true });
  manager.restore(await manager.prepare("main", 0, old.request), 1); const holder = manager.acquire("main");
  const preparation = manager.prepare("main", 1, pending.request);
  const observed = preparation.catch(error => error);
  const closing = manager.close(); expect(manager.close()).toBe(closing);
  expect(() => manager.acquire("main")).toThrow("closed");
  unblock(); expect(await observed).toMatchObject({ code: "CLOSED" });
  let finished = false; void closing.then(() => { finished = true; });
  await Promise.resolve(); expect(finished).toBe(false);
  await holder.release(); await closing; expect(finished).toBe(true);
});
it("rejects missing codecs before behavior activation", async () => {
  const { manager, disposed } = await setup(); const bad = await fixture("bad", { badCodec: true });
  await expect(manager.prepare("main", 0, bad.request)).rejects.toMatchObject({ code: "PREPARE_FAILED", cause: { message: "Missing Harness codec: plugin/fixture.harness/state" } });
  expect(disposed).toEqual([]); expect(() => manager.acquire("main")).toThrow("No active"); await manager.close();
});
it("documents that module globals are shared even across isolated instances of the same artifact", async () => {
  const { manager } = await setup(); const artifact = await fixture("shared");
  manager.restore(await manager.prepare("a", 0, artifact.request), 1); manager.restore(await manager.prepare("b", 0, artifact.request), 1);
  const a = manager.acquire("a"); const b = manager.acquire("b");
  expect(a.getService<Reader>("reader")!.count()).toBe(1); expect(b.getService<Reader>("reader")!.count()).toBe(2);
  await a.release(); await b.release(); await manager.close();
});
it("isolates inherited registrations between lease scopes and removes them on release", async () => {
  const { manager } = await setup(); const a = await fixture("a"); const b = await fixture("b");
  manager.restore(await manager.prepare("a", 0, a.request), 1); manager.restore(await manager.prepare("b", 0, b.request), 1);
  const first = manager.acquire("a"); const second = manager.acquire("b");
  expect(first.scope.scopeKey).not.toBe(second.scope.scopeKey);
  first.scope.tools.register({ id: "search", owner: "fixture", value: "old-tool" });
  second.scope.tools.register({ id: "search", owner: "fixture", value: "new-tool" });
  expect(first.scope.tools.get("search")?.value).toBe("old-tool");
  expect(second.scope.tools.get("search")?.value).toBe("new-tool");
  await first.release(); expect(() => first.getService("reader")).toThrow("disposed");
  expect(first.scope.tools.localEntries()).toEqual([]);
  expect(second.scope.tools.get("search")?.value).toBe("new-tool");
  expect(await second.getService<Reader>("reader")!.read()).toBe("b:b");
  await second.release(); await manager.close(); expect(manager.inspect()).toEqual([]);
});
it("rejects invalid artifacts before mounting and lets the current generation serve another holder", async () => {
  const { manager } = await setup(); const old = await fixture("old"); const invalid = await fixture("invalid");
  manager.restore(await manager.prepare("main", 0, old.request), 1);
  await writeFile(join(invalid.artifact.root, "dep.mjs"), 'export const label = "corrupt";');
  await expect(manager.prepare("main", 1, invalid.request)).rejects.toMatchObject({ code: "PREPARE_FAILED" });
  const holder = manager.acquire("main"); expect(await holder.getService<Reader>("reader")!.read()).toBe("old:old");
  await holder.release(); await manager.close();
});
it("retains the current selection after an import error or missing Host capability", async () => {
  const { manager } = await setup(); const old = await fixture("old"); const broken = await fixture("broken", { failImport: true });
  manager.restore(await manager.prepare("main", 0, old.request), 1);
  await expect(manager.prepare("main", 1, broken.request)).rejects.toMatchObject({ cause: { message: "fixture import failed" } });
  const composition = { ...old.request.composition, entries: old.request.composition.entries.map(entry => ({ ...entry, requiredCapabilities: ["missing-capability"] })) };
  await expect(manager.prepare("main", 1, { ...old.request, composition })).rejects.toMatchObject({ cause: { message: "Missing Harness Host capability: reader/missing-capability" } });
  const holder = manager.acquire("main"); expect(await holder.getService<Reader>("reader")!.read()).toBe("old:old");
  await holder.release(); await manager.close();
});

it("derives execution identity from actual configuration rather than a caller-supplied composition digest", async () => {
  const { manager } = await setup(); const value = await fixture("identity");
  const first = await manager.prepare("main", 0, value.request);
  const changed = await manager.prepare("main", 0, { ...value.request, composition: { ...value.request.composition, entries: value.request.composition.entries.map(e => ({ ...e, config: { setting: "changed" } })) } });
  expect(first.executionDigest).not.toBe(changed.executionDigest);
  await manager.close();
});

it("retires an unused current generation so the same id can be mounted again, and refuses while it is held", async () => {
  const { manager } = await setup(); const value = await fixture("retire");
  manager.restore(await manager.prepare("a", 0, value.request), 1);
  manager.restore(await manager.prepare("b", 0, value.request), 1);
  const held = manager.acquire("a");
  expect(await manager.retire("a")).toBe(false);
  expect(manager.running("a")).toBeDefined();
  expect(await manager.retire("missing")).toBe(false);
  await held.release();
  const other = manager.acquire("b");
  expect(await manager.retire("a")).toBe(true);
  expect(manager.running("a")).toBeUndefined(); expect(() => manager.acquire("a")).toThrow("No active");
  // the other id is untouched, and the retired one is disposed (not left in the records)
  expect(manager.inspect().filter(item => item.harnessId === "a")).toEqual([]);
  expect(manager.users("b")).toBe(1);
  manager.restore(await manager.prepare("a", 0, value.request), 1);
  const again = manager.acquire("a"); expect(again.revision).toBe(1);
  await again.release(); await other.release(); await manager.close();
});
it("reports a Harness to the observer once per harnessId@revision, however often it is mounted again", async () => {
  const root = await createCordisRoot(); roots.push(root);
  await root.mount("host", ctx => ctx.provide("host", { disposed: [] }), { provides: ["host"] });
  const activated: string[] = [];
  const manager = new HarnessGenerations(root.context, { observe: ({ harnessId }) => ({ observer: { observePlugin: () => undefined }, activated: revision => { activated.push(`${harnessId}@${revision}`); }, failed() {}, discarded() {} }) });
  const artifact = await fixture("a");
  // Mount, drop (an idle unload) and mount again: the same revision is reported to the statistics only once.
  manager.restore(await manager.prepare("agt_a", 0, artifact.request), 1);
  expect(await manager.retire("agt_a")).toBe(true);
  manager.restore(await manager.prepare("agt_a", 0, artifact.request), 1);
  // Another Agent under the same revision, and a real in-place change (a new revision), are still reported.
  manager.restore(await manager.prepare("agt_b", 0, artifact.request), 1);
  await manager.replaceInPlace("agt_a", 1, artifact.request);
  expect(activated).toEqual(["agt_a@1", "agt_b@1", "agt_a@2"]);
  await manager.close();
});
