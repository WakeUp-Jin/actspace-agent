import { afterEach, expect, it } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HostAdmin, requestHostAdmin } from "../admin.js";
const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
it.runIf(process.platform === "win32")("rejects a pre-existing admin directory with inherited access", async () => {
  const root = await mkdtemp(join(tmpdir(), "host-inherited-")); roots.push(root);
  const { mkdir } = await import("node:fs/promises");
  await mkdir(join(root, "host-admin"));
  const admin = new HostAdmin(root, async () => null);
  await expect(admin.open()).rejects.toThrow();
  await expect(requestHostAdmin(root, "status")).rejects.toThrow();
}, 15_000);

it("keeps one Host writer and returns private management responses", async () => {
  const root = await mkdtemp(join(tmpdir(), "host-admin-")); roots.push(root);
  const admin = new HostAdmin(root, async request => ({ state: "ready", command: request.command }));
  await admin.open(); admin.start();
  try {
    const second = new HostAdmin(root, async () => null);
    await expect(second.open()).rejects.toThrow();
    expect(await requestHostAdmin(root, "status")).toEqual({ state: "ready", command: "status" });
  } finally { await admin.close(); }
});

it("uses one canonical launcher lease and checks the whole owner record", async () => {
  const { acquireDesktopLauncher, verifyHostOwner, readHostOwner } = await import("@actspace/host-lock");
  const { symlink, mkdir } = await import("node:fs/promises");
  const root = await mkdtemp(join(tmpdir(), "launcher-")); roots.push(root);
  const data = join(root, "actual"), alias = join(root, "alias");
  await mkdir(data); await symlink(data, alias, "junction");
  const launcher = await acquireDesktopLauncher(alias);
  const admin = new HostAdmin(data, async () => null);
  await admin.open();
  try {
    await expect(acquireDesktopLauncher(data)).rejects.toThrow();
    const owner = admin.owner;
    expect(await readHostOwner(alias)).toEqual(owner);
    expect(await verifyHostOwner(owner)).toBe(true);
    expect(await verifyHostOwner({ ...owner, startedAt: owner.startedAt + 1 })).toBe(false);
    expect(await verifyHostOwner({ ...owner, holderId: "changed" })).toBe(false);
    await expect(new HostAdmin(alias, async () => null).open()).rejects.toThrow();
  } finally { await admin.close(); await launcher.dispose(); }
});
it.each(["desktop", "systemd"] as const)("never replaces a connected or managed %s service", async launch => {
  const root = await mkdtemp(join(tmpdir(), "managed-")); roots.push(root);
  const admin = new HostAdmin(root, async () => ({ accepted: true }), { launch, connected: () => true });
  await admin.open(); admin.start();
  try {
    await expect(new HostAdmin(root, async () => null, { launch: "desktop", replace: true }).open()).rejects.toThrow();
    await expect(requestHostAdmin(root, "replace", { owner: { ...admin.owner, holderId: "wrong" } })).rejects.toThrow();
    await admin.assertOwned();
  } finally { await admin.close(); }
});
it.each(["manual", "desktop"] as const)("replaces a verified %s service only after release", async launch => {
  const root = await mkdtemp(join(tmpdir(), "replace-")); roots.push(root);
  const admin = new HostAdmin(root, async request => {
    if (request.command !== "replace") throw new Error();
    setTimeout(() => void admin.close(), 100);
    return { accepted: true };
  }, { launch, connected: () => false });
  await admin.open(); admin.start();
  const previous = admin.owner;
  const next = new HostAdmin(root, async () => null, { launch: "desktop", replace: true });
  try {
    await next.open();
    expect(next.owner.holderId).not.toBe(previous.holderId);
    expect(next.owner.launch).toBe("desktop");
  } finally { await next.close(); await admin.close(); }
});

it("merges concurrent offline model additions using the same directory lease", async () => {
  const { configureModels } = await import("../model-command.js");
  const { ServiceSettings } = await import("@actspace/settings");
  const root = await mkdtemp(join(tmpdir(), "adds-")); roots.push(root);
  await Promise.all(["one", "two"].map(id => configureModels(root, {
    id, key: "fixture-" + id, type: "openai-completions", models: [id], baseUrl: "http://127.0.0.1:1",
  })));
  const store = await ServiceSettings.readOnly(root);
  try {
    expect(Object.keys(store.current.models.connections).sort()).toEqual(["one", "two"]);
    expect(store.read("connection", "one")).toBe("fixture-one");
    expect(store.read("connection", "two")).toBe("fixture-two");
  } finally { await store.dispose(); }
});
