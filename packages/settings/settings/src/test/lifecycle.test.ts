import { mkdtemp, readFile, rm, writeFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { expect, it, onTestFinished, vi } from "vitest";
import type { SettingsV4Tools } from "@actspace/shared";
import { ServiceSettings, addModels, modelConfig, apply, SETTINGS_HOST, SETTINGS_SERVICE } from "../index.js";
/** A settings directory for the running test, removed when the test finishes. */
const home = async () => {
  const root = await mkdtemp(join(tmpdir(), "service-settings-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  return root;
};
const owned = async () => {};
const model = { id: "fixture", type: "openai-completions", models: ["m"], baseUrl: "http://127.0.0.1" } as const;
it("only exposes the public facade and refuses operations after disposal", async () => {
  const store = await ServiceSettings.open(await home(), owned);
  const provide = vi.fn();
  apply({ get: name => name === SETTINGS_HOST.id ? store : undefined, provide });
  expect(provide.mock.calls[0]?.[0]).toBe(SETTINGS_SERVICE.id);
  expect(provide.mock.calls[0]?.[1]).not.toHaveProperty("read");
  await store.dispose();
  await expect(store.markGood()).rejects.toThrow("closed");
});
it("serializes writers, rejects stale revisions and preserves fields on re-read", async () => {
  const store = await ServiceSettings.open(await home(), owned);
  const [a, b] = await Promise.all([
    store.update({ expectedRevision: "0", namespace: "skills", patch: { disabled: ["x"] } }),
    store.update({ expectedRevision: "0", namespace: "tools", patch: { disabledTools: ["y"] } }),
  ]);
  expect(a.ok).toBe(true);
  if (b.ok) throw new Error("lost update");
  expect(b.code).toBe("revision_conflict");
  await store.update({ expectedRevision: b.latest.revision, namespace: "tools", patch: { disabledTools: ["y"] } });
  const reopened = await ServiceSettings.open(store.root, owned);
  expect(reopened.current).toMatchObject({ skills: { disabled: ["x"] }, tools: { disabledTools: ["y"] } });
  expect(reopened.current.general).not.toHaveProperty("shortcuts");
});
it("rejects unknown namespace and reserved patch keys without advancing the revision", async () => {
  const store = await ServiceSettings.open(await home(), owned);
  try {
    for (const update of [
      { namespace: "__proto__", patch: { disabled: [] } },
      { namespace: "skills", patch: { ["__proto__"]: {}, disabled: [] } },
    ]) await expect(store.update({ ...update, expectedRevision: "0" } as never)).rejects.toThrow("Invalid service settings");
    expect(store.revision).toBe("0");
  } finally { await store.dispose(); }
});
it("persists independent plugin and search switches when the next patch changes another row", async () => {
  const store = await ServiceSettings.open(await home(), owned);
  for (const patch of [
    { plugins: { "browser-tools": true }, searchProviders: { tavily: { enabled: false } } },
    { plugins: { "english-learning": true }, searchProviders: { deepseek: { enabled: true } } },
    { plugins: { "browser-tools": false }, disabledTools: ["read_file"] },
  ] satisfies Partial<SettingsV4Tools>[]) {
    const result = await store.update({ expectedRevision: store.revision, namespace: "tools", patch });
    expect(result.ok).toBe(true);
  }
  await store.dispose();
  const reopened = await ServiceSettings.open(store.root, owned);
  expect(reopened.current.tools.plugins).toEqual({ "browser-tools": false, "english-learning": true });
  expect(reopened.current.tools.searchProviders).toEqual({ tavily: { enabled: false }, deepseek: { enabled: true } });
  expect(reopened.current.tools.disabledTools).toEqual(["read_file"]);
  await reopened.dispose();
});
it("preserves a tested connection when adding a model but forgets the result after a route change", async () => {
  const store = await ServiceSettings.open(await home(), owned);
  try {
    const relay = { ...model, type: "anthropic-messages" as const, models: ["m"] };
    await addModels(store, { ...relay, key: "fixture-only" }, store.revision);
    await store.commit(store.revision, ["models"], ({ settings }) => {
      const connection = settings.models.connections.fixture;
      connection.authMode = "auto";
      connection.resolvedAuth = "bearer";
      connection.lastConnection = { status: "available", checkedAt: "2026-11-12T00:00:01.000Z" };
    });
    await addModels(store, { ...relay, models: ["n"] }, store.revision);
    expect(store.current.models.connections.fixture).toMatchObject({ lastConnection: { status: "available" }, resolvedAuth: "bearer" });
    await addModels(store, { ...relay, baseUrl: "http://127.0.0.1:7002" }, store.revision);
    expect(store.current.models.connections.fixture.lastConnection).toEqual({ status: "untested" });
    expect(store.current.models.connections.fixture.resolvedAuth).toBeUndefined();
  } finally { await store.dispose(); }
});
it("switches references atomically, prepares before commit and never exposes credentials", async () => {
  const root = await home(), store = await ServiceSettings.open(root, owned);
  const first = "fixture-connection-before-rotation";
  const rejected = "fixture-connection-failed-prepare";
  const second = "fixture-connection-after-rotation";
  const subscription = "fixture-subscription-account-value";
  const routes: string[] = [];
  store.prepareModels((_settings, read) => {
    const key = read("fixture")!;
    if (key === rejected) throw new Error("prepare");
    return () => routes.push(key);
  });
  const add = (key: string) => addModels(store, { ...model, models: ["m"], key }, store.revision);
  await add(first); await expect(add(rejected)).rejects.toThrow("prepare");
  expect(store.read("connection", "fixture")).toBe(first);
  await add(second);
  expect(routes).toEqual([first, second]);
  await store.port("subscription").set("subscription:account:a", subscription);
  expect(await store.port("subscription").get("subscription:account:a")).toBe(subscription);
  expect(await store.port("remote").get("subscription:account:a")).toBeUndefined();
  const reopened = await ServiceSettings.open(root, owned);
  expect(reopened.read("connection", "fixture")).toBe(second);
  expect(modelConfig(reopened.current).defaultModel).toBe("fixture/m");
  const path = join(root, "secrets.json");
  const info = await stat(path);
  expect(info.isFile()).toBe(true);
  expect(info.nlink).toBe(1);
  if (process.platform !== "win32") expect(info.mode & 0o777).toBe(0o600);
  expect(await readFile(path, "utf8")).not.toContain(first);
  const settings = await readFile(store.path, "utf8");
  const snapshot = JSON.stringify(store.snapshot());
  for (const value of [first, rejected, second, subscription]) {
    expect(settings).not.toContain(value);
    expect(snapshot).not.toContain(value);
  }
});
it("rejects old keys without migrating them or repairing Unix permissions", async () => {
  const root = await home(), path = join(root, "secrets.json");
  await writeFile(path, "{}", { mode: 0o644 });
  await expect(ServiceSettings.open(root, owned)).rejects.toThrow(process.platform === "win32" ? "第 2 版" : "chmod 600");
  expect(await readFile(path, "utf8")).toBe("{}");
  if (process.platform !== "win32") expect((await stat(path)).mode & 0o777).toBe(0o644);
});

it("uses the last published reference after losing ownership between staging and publication", async () => {
  const root = await home();
  let checks = 0;
  const store = await ServiceSettings.open(root, async () => {
    if (++checks === 4) throw new Error("lost lease");
  });
  const add = (key: string) => addModels(store, { ...model, models: ["m"], key }, store.revision);
  await add("original");
  const published = store.revision;
  await expect(add("unpublished")).rejects.toThrow("lost lease");
  expect(await readFile(join(root, "secrets.json"), "utf8")).toContain("unpublished");
  await store.dispose();
  const reader = await ServiceSettings.readOnly(root);
  expect(reader.revision).toBe(published);
  expect(reader.read("connection", "fixture")).toBe("original");
  await expect(reader.markGood()).rejects.toThrow("Read-only");
  await reader.dispose();
});

it("rejects malformed service values before publishing or notifying", async () => {
  const store = await ServiceSettings.open(await home(), owned);
  const notify = vi.fn();
  store.subscribe(notify);
  await expect(store.update({ expectedRevision: "0", namespace: "media",
    patch: { imageGeneration: { model: "m", baseUrl: "http://example.invalid" } } })).rejects.toThrow("HTTPS");
  await expect(store.update({ expectedRevision: "0", namespace: "general",
    patch: { taskDefaults: { maxOutputTokens: -1, temperature: null, chatCompactionTriggerRatio: 0.8 } } })).rejects.toThrow("Invalid");
  expect(store.revision).toBe("0");
  expect(notify).not.toHaveBeenCalled();
  await store.dispose();
});
