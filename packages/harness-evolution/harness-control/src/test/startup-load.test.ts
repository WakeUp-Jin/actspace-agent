import { mkdir, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { readApprovedState } from "@actspace/boot";
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, harness } from "./fixtures.js";

afterEach(cleanup);

describe("startup with a launcher selection", () => {
  it("rejects a failed pending Harness so the launcher fails the edit instead of merging a skipped bundle", async () => {
    const h = await harness();
    const broken = await h.bundle("broken", true);
    await expect(h.start({ level: "pending", selection: h.selection([broken]) })).rejects.toThrow();
    expect((await readApprovedState(h.path)).fallbacks).toEqual([]);
  });

  it("loads two bundles over the built-in Harness", async () => {
    const h = await harness();
    const a = await h.bundle("a");
    const b = await h.bundle("b");
    const control = await h.start({ level: "approved", selection: h.selection([a, b]) });
    expect(control.inspect().blocked).toBe("");
    expect(await h.services(control, ["reader", "svc.a", "svc.b"])).toEqual({ reader: "base", "svc.a": "custom.a", "svc.b": "custom.b" });
    expect(control.startupReport()).toEqual({ level: "approved", commit: "c1", skipped: [] });
  });

  it("skips the bundle whose apply throws, loads the other and records a bundle fallback", async () => {
    const h = await harness();
    const a = await h.bundle("a");
    const b = await h.bundle("b", true);
    const control = await h.start({ level: "approved", selection: h.selection([b, a]) });
    expect(control.inspect().blocked).toBe("");
    expect(await h.services(control, ["reader", "svc.a", "svc.b"])).toEqual({ reader: "base", "svc.a": "custom.a", "svc.b": undefined });
    expect(control.startupReport()?.skipped).toEqual([expect.objectContaining({ bundle: "b", message: expect.stringContaining("custom.b apply failed") })]);
    expect((await readApprovedState(h.path)).fallbacks).toEqual([expect.objectContaining({ scope: "bundle", bundle: "b", commit: "c1", failure: expect.objectContaining({ pluginId: "custom.b" }) })]);
  });

  it("falls back to the built-in Harness when both bundles are broken and conversations still work", async () => {
    const h = await harness();
    const a = await h.bundle("a", true);
    const b = await h.bundle("b", true);
    const control = await h.start({ level: "approved", selection: h.selection([a, b]) });
    expect(control.inspect().blocked).toBe("");
    expect(await h.services(control, ["reader", "svc.a", "svc.b"])).toEqual({ reader: "base", "svc.a": undefined, "svc.b": undefined });
    expect(control.startupReport()?.skipped.map((item) => item.bundle).sort()).toEqual(["a", "b"]);
    expect((await readApprovedState(h.path)).fallbacks).toHaveLength(2);
  });

  it("skips a bundle whose artifact is missing", async () => {
    const h = await harness();
    const a = await h.bundle("a");
    const b = await h.bundle("b");
    await rm(join(h.options.artifactRoot, b.artifact.artifactId), { recursive: true, force: true });
    const control = await h.start({ level: "approved", selection: h.selection([a, b]) });
    expect(await h.services(control, ["svc.a", "svc.b"])).toEqual({ "svc.a": "custom.a", "svc.b": undefined });
    expect(control.startupReport()?.skipped).toEqual([expect.objectContaining({ bundle: "b", message: expect.stringContaining(b.artifact.artifactId) })]);
  });

  it("leaves out a bundle the launcher skipped before mounting and records it", async () => {
    const h = await harness();
    const a = await h.bundle("a");
    const b = await h.bundle("b");
    const control = await h.start({ level: "approved", selection: h.selection([a, b]), skip: [{ bundle: "b", message: "bundles/b/plugins/tools/plugin.ts:3: TS2339" }] });
    expect(await h.services(control, ["svc.a", "svc.b"])).toEqual({ "svc.a": "custom.a", "svc.b": undefined });
    expect(control.startupReport()?.skipped).toEqual([{ bundle: "b", message: "bundles/b/plugins/tools/plugin.ts:3: TS2339" }]);
    expect((await readApprovedState(h.path)).fallbacks).toEqual([expect.objectContaining({ scope: "bundle", bundle: "b", failure: expect.objectContaining({ message: expect.stringContaining("TS2339") }) })]);
  });

  it("drops a later bundle that targets an entry the skipped bundle inserted", async () => {
    const h = await harness();
    const a = await h.bundle("a", true);
    const b = await h.bundle("b");
    const control = await h.start({ level: "approved", selection: h.selection([a, { ...b, operation: { ...b.operation, after: "a-tools" } as typeof b.operation }]) });
    expect(control.inspect().blocked).toBe("");
    expect(control.startupReport()?.skipped).toEqual([expect.objectContaining({ bundle: "a" }), expect.objectContaining({ bundle: "b", dependsOn: "a" })]);
  });

  it("mounts only the built-in Harness when a profile override alone fails", async () => {
    const h = await harness();
    const control = await h.start({ level: "approved", selection: h.selection([], [{ id: "profile#1", kind: "disable", target: "no-such-entry" }]) });
    expect(control.inspect().blocked).toBe("");
    expect(control.startupReport()?.builtinOnly?.message).toContain("no-such-entry");
    expect((await readApprovedState(h.path)).fallbacks).toEqual([expect.objectContaining({ scope: "harness" })]);
  });

  it("restores the stored revision when the same selection starts again, and records a new one when it changes", async () => {
    const h = await harness();
    const a = await h.bundle("a");
    const first = await h.start({ level: "approved", selection: h.selection([a]) });
    const revision = first.inspect().current!.revision;
    await first.close();
    const again = await h.start({ level: "approved", selection: h.selection([a]) });
    expect(again.inspect().current!.revision).toBe(revision);
    await again.close();
    const builtin = await h.start({ level: "builtin" });
    expect(builtin.inspect().current!.revision).toBe(revision + 1);
    expect(await h.services(builtin, ["svc.a"])).toEqual({ "svc.a": undefined });
  });
});

it("restarts with a pure context artifact, retains it in the mount and exposes the selected commit on runs", async () => {
  const { publishPluginArtifact, pluginId } = await import("@actspace/cordis-adapter");
  const { contextBundleNames, operationBundle, remapArtifacts, withoutBundle } = await import("../startup.js");
  const h = await harness(true);
  const sourceRoot = join(h.path, "context-only"); await mkdir(join(sourceRoot, "context"), { recursive: true });
  await writeFile(join(sourceRoot, "context/system.md"), "---\nmode: append\n---\ncheck\n");
  const artifact = await publishPluginArtifact({ sourceRoot, artifactRoot: h.options.artifactRoot, files: ["context/system.md"], plugin: { schemaVersion: 1, pluginId: pluginId("custom.texts"), version: "1", name: "texts", runtimeContract: "actspace.runtime.v2", source: { kind: "evolved", reference: "custom:texts" }, codecs: [], behaviors: [], contributions: { services: [], events: [], contributions: [] } } });
  const operation = { id: "context-files#host", kind: "replace-config" as const, target: "context-files", config: { bundles: [{ name: "texts", artifactId: artifact.artifactId }], residentLimit: 1234 } };
  const selection = { ...h.selection([], [operation], "merged-commit"), bundles: { texts: artifact.artifactId } };
  expect(operationBundle(operation)).toBeUndefined();
  expect(contextBundleNames(selection.harnessPatch!)).toEqual(["texts"]);
  const control = await h.start({ level: "approved", selection });
  expect(control.startupReport()?.skipped).toEqual([]);
  expect(control.startupReport()?.builtinOnly).toBeUndefined();
  const lease = await control.acquire("main");
  try {
    expect(lease.commit).toBe("merged-commit");
    expect(lease.getService<{ read(): unknown }>("context.config")!.read()).toEqual(operation.config);
    expect(control.inspect().current?.description.artifactIds).toContain(artifact.artifactId);
  } finally { await lease.release(); }
  expect(remapArtifacts(selection.harnessPatch!, new Map([[artifact.artifactId, "rebuilt"]])).operations[0]).toMatchObject({ config: { bundles: [{ name: "texts", artifactId: "rebuilt" }], residentLimit: 1234 } });
  expect(withoutBundle(selection.harnessPatch!, "texts").patch.operations[0]).toMatchObject({ config: { bundles: [] } });
  await control.close();
  await rm(artifact.root, { recursive: true, force: true });
  const fallback = await h.start({ level: "approved", selection });
  expect(fallback.startupReport()?.skipped).toEqual([expect.objectContaining({ bundle: "texts" })]);
});
