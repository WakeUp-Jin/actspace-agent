import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { expect, it } from "vitest";
import { ServiceSettings } from "@actspace/settings";
import { HostMethodRegistry } from "../rpc.js";
import { registerSettings } from "../settings-methods.js";

it.each(["prompt", "settings"])("failed %s replacement leaves the old prompt and revision after reopening", async fail => {
  const root = await mkdtemp(join(tmpdir(), "prompt-commit-"));
  const path = join(root, "AGENTS.md");
  const store = await ServiceSettings.open(root, async () => {});
  const registry = new HostMethodRegistry();
  registerSettings(registry, store);
  const caller = { deviceId: "d", connectionId: "c", notify() {}, onClose() {}, afterReply() {} };
  const revision = store.revision;
  const events: string[] = [];
  store.subscribe(event => events.push(event.revision));
  const save = () => registry.resolve("settings.writeSystemPrompt")!({expectedRevision: revision, content: "new"}, caller);
  try {
    const blocker = fail === "prompt" ? path : store.path;
    if (fail === "settings") await writeFile(path, "original");
    await mkdir(blocker);
    await expect(save()).rejects.toThrow();
    await rm(blocker, {recursive:true});
    expect(events).toEqual([]);
    expect(store.revision).toBe(revision);
    const disk = await ServiceSettings.readOnly(root);
    expect(disk.revision).toBe(revision);
    await disk.dispose();
    if (fail === "settings") expect(await readFile(path, "utf8")).toBe("original");
    await expect(save()).resolves.toEqual({path, content:"new"});
    expect(events).toEqual([store.revision]);
    await expect(save()).rejects.toMatchObject({kind:"CONFLICT"});
    const reopened = await ServiceSettings.readOnly(root);
    const methods = new HostMethodRegistry();
    registerSettings(methods, reopened);
    expect(reopened.revision).toBe(store.revision);
    expect(await methods.resolve("settings.readSystemPrompt")!({}, caller)).toEqual({path, content:"new"});
    await reopened.dispose();
  } finally { await store.dispose(); await rm(root, {recursive:true, force:true}); }
});
