import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { HostMethodRegistry } from "../../packages/host/agent-host/dist/rpc.js";
import { ScheduleSource } from "../../packages/im/im-schedule/dist/service.js";
import { registerSubscriptionMethods } from "../../packages/im/subscription/dist/host-methods.js";
import { createSubscriptionService } from "../../packages/im/subscription/dist/service.js";
import { SubscriptionStorage } from "../../packages/im/subscription/dist/storage.js";
import { ServiceSettings } from "../../packages/settings/settings/dist/index.js";

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), "subscription-publication-"));
  let checksUntilRefusal = 0;
  const settings = await ServiceSettings.open(root, async () => {
    if (checksUntilRefusal && --checksUntilRefusal === 0) throw Error("publication refused");
  });
  const secrets = settings.port("subscription");
  const registry = new HostMethodRegistry(undefined, settings);
  const delivered = [], diagnostics = [];
  const service = createSubscriptionService({
    dataRoot: root, secrets, space: { deliver: async event => delivered.push(event) },
    onError(message) { diagnostics.push(message); throw Error("logger unavailable"); },
  });
  await service.open();
  const unregister = registerSubscriptionMethods(registry, service);
  t.after(async () => {
    unregister();
    await service.dispose();
    await settings.dispose();
    await rm(root, { recursive: true, force: true });
  });
  let now = 1000, host;
  const plugin = new ScheduleSource(() => now);
  plugin.start = async current => { host = current; };
  const { kind, configSchema } = plugin;
  service.registerSource({ definition: { kind, displayName: kind, configSchema, supportsReply: false }, plugin });
  const invoke = (method, params) => registry.resolve(`subscriptions.${method}`)(
    { ...params, expectedRevision: settings.revision },
    { deviceId: "local", connectionId: "test", onClose() {}, afterReply() {}, notify() {} },
  );
  const create = spaceId => invoke("create", {
    spaceId, input: { source: kind, name: "Reminder", filter: { mode: "interval", minutes: 60, timezone: "UTC", text: "once" } },
  });
  return {
    root, settings, secrets, service, diagnostics, delivered, invoke, create,
    refuse: () => { checksUntilRefusal = 2; },
    tick: async (elapsed = 0) => { now += elapsed; await plugin.tick(host); await service.flushPending(); },
  };
}

for (const mode of ["delete", "forgetSpace"]) {
  test(`cursor I/O after ${mode} cannot turn a published creation into a second reminder`, async t => {
    const f = await fixture(t);
    const spaceId = "spc_one", other = "spc_other";
    const { value: original } = await f.create(spaceId);
    await f.tick();
    const storage = new SubscriptionStorage(f.root, f.secrets);
    const cursor = async () => (await storage.readCursors()).schedule[`schedule:${original.id}`];
    assert.ok(await cursor());
    const blocked = t.mock.method(SubscriptionStorage.prototype, "writeCursors", async () => {
      throw Object.assign(Error("private details"), { code: "EACCES" });
    });
    if (mode === "delete") assert.equal((await f.invoke("delete", { spaceId, subscriptionId: original.id })).ok, true);
    else await f.service.forgetSpace(spaceId);
    const revision = f.settings.revision, changes = [];
    const off = f.settings.subscribe(change => changes.push(change.revision));
    const result = await f.create(other);
    off();
    assert.equal(result.ok, true);
    assert.notEqual(f.settings.revision, revision);
    assert.deepEqual(changes, [f.settings.revision]);
    assert.equal(blocked.mock.callCount(), 2);
    assert.equal(f.diagnostics.length, 2);
    assert.match(f.diagnostics[0], /cursor/i);
    assert.doesNotMatch(f.diagnostics.join(), /private details/);
    const disk = await ServiceSettings.readOnly(f.root);
    try {
      const config = await disk.port("subscription").readConfig(other);
      assert.deepEqual(config.subscriptions.map(s => s.id), [result.value.id]);
      assert.equal(disk.revision, f.settings.revision);
    } finally { await disk.dispose(); }
    assert.ok(await cursor());
    blocked.mock.restore();
    await f.service.update(other, result.value.id, { name: "Updated" });
    assert.equal(await cursor(), undefined);
    await f.tick();
    await f.tick(3600001);
    assert.deepEqual(f.delivered.map(event => event.subscriptionId), [result.value.id]);
    const before = f.settings.revision;
    f.refuse();
    await assert.rejects(f.create(other));
    assert.equal(f.settings.revision, before);
    assert.deepEqual((await f.service.list(other)).map(s => s.id), [result.value.id]);
    assert.deepEqual((await f.secrets.readConfig(other)).subscriptions.map(s => s.id), [result.value.id]);
  });
}

test("a proposal cannot publish before its notification has been staged", async t => {
  const f = await fixture(t);
  await f.service.list("spc_one");
  const before = f.settings.revision;
  const changes = [];
  const off = f.settings.subscribe(change => changes.push(change.revision));
  const afterCommit = f.secrets.afterCommit;
  f.secrets.afterCommit = () => { throw Error("registration failed"); };
  const propose = () => f.service.propose("spc_one", { source: "schedule", reason: "remind me" });
  await assert.rejects(propose());
  assert.equal(f.settings.revision, before);
  assert.equal(await f.secrets.readConfig("spc_one"), undefined);
  assert.deepEqual(await f.service.listProposals("spc_one"), []);
  assert.deepEqual(changes, []);
  f.secrets.afterCommit = afterCommit;
  const proposal = await propose();
  off();
  assert.deepEqual(changes, [f.settings.revision]);
  assert.deepEqual(await f.service.listProposals("spc_one"), [proposal]);
});

test("a failed credential read during source refresh does not reject an already published write", async t => {
  const f = await fixture(t);
  const before = f.settings.revision;
  const get = f.secrets.get;
  f.secrets.get = async key => {
    if (f.settings.revision !== before) throw Error("private details");
    return get(key);
  };
  const result = await f.create("spc_one");
  assert.equal(result.ok, true);
  assert.notEqual(f.settings.revision, before);
  assert.equal(f.diagnostics.length, 1);
  assert.match(f.diagnostics[0], /source/i);
  assert.doesNotMatch(f.diagnostics[0], /private details/);
  f.secrets.get = get;
  await f.service.update("spc_one", result.value.id, { name: "Updated" });
  await f.tick();
  await f.tick(3600001);
  assert.deepEqual(f.delivered.map(event => event.subscriptionId), [result.value.id]);
});
