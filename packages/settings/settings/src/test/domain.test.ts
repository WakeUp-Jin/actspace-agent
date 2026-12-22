import { readFileSync } from "node:fs";
import { mkdtemp, open, rm, type FileHandle } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { expect, it, onTestFinished, vi } from "vitest";
import { ServiceSettings } from "../index.js";

it("persists the optional visual cursor flag separately from plugin activation and rejects non-booleans", async () => {
  const root = await mkdtemp(join(tmpdir(), "settings-computer-use-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const store = await ServiceSettings.open(root, async () => {});
  try {
    expect(store.current.tools.computerUseVisualCursor).toBeUndefined();
    const write = (computerUseVisualCursor: boolean) => store.update({
      namespace: "tools", expectedRevision: store.revision, patch: { computerUseVisualCursor },
    });
    expect((await write(false)).ok).toBe(true);
    const before = store.revision;
    await expect(write("false" as unknown as boolean)).rejects.toThrow("Invalid service settings");
    expect(store.revision).toBe(before);
  } finally { await store.dispose(); }
  const reopened = await ServiceSettings.readOnly(root);
  try {
    expect(reopened.current.tools.computerUseVisualCursor).toBe(false);
    expect(reopened.current.tools.plugins?.["computer-use"]).toBeUndefined();
  } finally { await reopened.dispose(); }
});

it.skipIf(process.platform === "win32")("keeps both key generations if syncing the published settings directory fails", async () => {
  const root = await mkdtemp(join(tmpdir(), "settings-sync-"));
  const store = await ServiceSettings.open(root, async () => {});
  const port = store.port("subscription");
  const dir = await open(root, "r");
  const prototype: FileHandle = Object.getPrototypeOf(dir);
  await dir.close();
  const sync = prototype.sync;
  await port.set("first", "old");
  const before = store.revision;
  let directories = 0;
  const mock = vi.spyOn(prototype, "sync").mockImplementation(async function (this: FileHandle) {
    if ((await this.stat()).isDirectory() && ++directories === 2) throw new Error("directory sync failed");
    return sync.call(this);
  });
  try {
    await port.set("first", "new");
    expect(store.revision).not.toBe(before);
    expect(await port.get("first")).toBe("new");
    const values = JSON.parse(readFileSync(join(root, "secrets.json"), "utf8")).providerCredentials;
    expect(Object.values(values).sort()).toEqual(["new", "old"]);
    const reopened = await ServiceSettings.readOnly(root);
    try { expect(await reopened.port("subscription").get("first")).toBe("new"); }
    finally { await reopened.dispose(); }
  } finally { mock.mockRestore(); await store.dispose(); await rm(root, { recursive: true, force: true }); }
});

it.each(["subscription", "remote"] as const)("publishes %s configuration and credential references once, even through interrupted writes", async purpose => {
  const root = await mkdtemp(join(tmpdir(), "settings-domain-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const read = async () => {
    const reader = await ServiceSettings.readOnly(root);
    const port = reader.port(purpose);
    try { return [await port.readConfig("list"), await port.get("account"), reader.revision]; }
    finally { await reader.dispose(); }
  };
  let interrupt = false, staged = false;
  const snapshots: unknown[] = [];
  const store = await ServiceSettings.open(root, async () => {
    snapshots.push(await read()); // Newly staged secret, still using the old public reference.
    if (interrupt && staged) throw new Error("lost writer lease");
  });
  const port = store.port(purpose);
  const write = async (name: string) => {
    await port.set("account", name + "-secret");
    expect(await port.get("account")).toBe(name + "-secret");
    await port.writeConfig("list", { account: name });
  };
  await store.commitDomain(store.revision, () => write("first"));
  const before = [{ account: "first" }, "first-secret", store.revision];
  const stale = store.revision;
  const notifications: unknown[] = [];
  const values = () => JSON.parse(readFileSync(join(root, "secrets.json"), "utf8")).providerCredentials;
  store.subscribe(({ revision }) => {
    const state = JSON.parse(readFileSync(store.path, "utf8"));
    notifications.push([state.domains[purpose + ":list"], values()[state.refs[purpose + ":account"]], revision,
      Object.values(values()).includes("first-secret")]);
  });
  const aborted = vi.fn(), committed = vi.fn();
  for (interrupt of [false, true]) {
    await expect(store.commitDomain(stale, async () => {
      port.onAbort(aborted); port.afterCommit(committed);
      await write("invalid");
      expect(await read()).toEqual(before);
      if (!interrupt) throw new Error("invalid field");
      staged = true;
    })).rejects.toThrow(interrupt ? "lost writer lease" : "invalid field");
    expect(await read()).toEqual(before);
    expect(notifications).toHaveLength(0);
  }
  expect(aborted).toHaveBeenCalledTimes(2);
  expect(committed).not.toHaveBeenCalled();
  interrupt = false;
  await store.commitDomain(stale, async () => {
    await write("second");
    port.afterCommit(committed);
  });
  const second = [{ account: "second" }, "second-secret", store.revision];
  expect(committed).toHaveBeenCalledTimes(1);
  expect(snapshots.slice(-2)).toEqual([before, before]);
  expect(notifications).toEqual([[...second, true]]);
  expect(await read()).toEqual(second);
  expect(Object.values(values())).not.toContain("first-secret");
  expect(readFileSync(store.path, "utf8")).not.toContain("-secret");
  expect(await store.port(purpose === "remote" ? "subscription" : "remote").readConfig("list")).toBeUndefined();
  const update = vi.fn(async () => port.writeConfig("other", { active: true }));
  await expect(store.commitDomain(stale, update)).rejects.toMatchObject({ kind: "CONFLICT" });
  expect(update).not.toHaveBeenCalled();
  await store.commitDomain(store.revision, update);
  expect((await read()).slice(0, 2)).toEqual(second.slice(0, 2));
  await store.commitDomain(store.revision, async () => {
    await port.delete("account");
    await port.writeConfig("list", undefined);
  });
  expect(await read()).toEqual([undefined, undefined, store.revision]);
  expect(await port.readConfig("other")).toEqual({ active: true });
  for (const key of ["", "../file", "x".repeat(321)]) {
    await expect(port.readConfig(key)).rejects.toThrow();
    await expect(port.writeConfig(key, {})).rejects.toThrow();
  }
  await store.dispose();
});

it("holds the common writer queue during domain validation and hides drafts from concurrent reads", async () => {
  const root = await mkdtemp(join(tmpdir(), "settings-concurrent-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const store = await ServiceSettings.open(root, async () => {});
  const port = store.port("remote");
  let resume!: () => void, ready!: () => void;
  const staged = new Promise<void>(resolve => { ready = resolve; });
  const pause = new Promise<void>(resolve => { resume = resolve; });
  const changes: string[] = [];
  store.subscribe(event => changes.push(event.revision));
  const first = store.commitDomain("0", async () => {
    await port.writeConfig("list", ["server"]);
    await port.set("server", "staged");
    ready();
    await pause;
  });
  await staged;
  const update = () => store.commit(store.revision, ["skills"], draft => { draft.settings.skills.disabled = ["demo"]; });
  const other = update();
  try {
    expect(await port.readConfig("list")).toBeUndefined();
    expect(await port.get("server")).toBeUndefined();
    expect(changes).toEqual([]);
  } finally { resume(); }
  await first;
  await expect(other).rejects.toMatchObject({ kind: "CONFLICT" });
  expect(changes).toEqual([store.revision]);
  await update();
  expect(changes).toHaveLength(2);
  expect(store.current.skills.disabled).toEqual(["demo"]);
  expect(await port.readConfig("list")).toEqual(["server"]);
  expect(await port.get("server")).toBe("staged");
  await store.dispose();
});

it("isolates plugin and bundle baselines from repeated recovery writes before and after reopening", async () => {
  const root = await mkdtemp(join(tmpdir(), "settings-history-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  let store = await ServiceSettings.open(root, async () => {});
  await store.commit("0", ["tools"], draft => { draft.settings.tools.plugins = { optional: true }; });
  await store.markGood();
  for (const reopen of [false, false, true]) {
    if (reopen) { await store.dispose(); store = await ServiceSettings.open(root, async () => {}); }
    await store.commit(store.revision, ["tools"], draft => {
      draft.settings.tools.plugins!.optional = false;
      draft.disabledBundles.push("demo");
    });
    expect(JSON.parse(readFileSync(store.path, "utf8")).lastGood).toMatchObject({ plugins: { optional: true }, disabledBundles: [] });
    await store.rollback(store.revision);
    expect(store.current.tools.plugins?.optional).toBe(true);
    expect(store.disabledBundles).toEqual([]);
  }
  await store.dispose();
});

it("stores evaluation credentials under their own purpose, readable after reopening and gone after delete", async () => {
  const root = await mkdtemp(join(tmpdir(), "settings-evaluation-"));
  const store = await ServiceSettings.open(root, async () => {});
  try {
    const port = store.port("evaluation");
    await port.set("modal-token-id", "ak-FAKE");
    expect(await port.get("modal-token-id")).toBe("ak-FAKE");
    expect(await store.port("subscription").get("modal-token-id")).toBeUndefined();
    const reopened = await ServiceSettings.readOnly(root);
    try { expect(await reopened.port("evaluation").get("modal-token-id")).toBe("ak-FAKE"); }
    finally { await reopened.dispose(); }
    await port.delete("modal-token-id");
    expect(await port.get("modal-token-id")).toBeUndefined();
  } finally { await store.dispose(); await rm(root, { recursive: true, force: true }); }
});
