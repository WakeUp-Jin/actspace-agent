import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import * as files from "../secrets.js";
import { ServiceSettings } from "../store.js";

const target = { bundle: "weather-tool", enabled: true };

it("does not invoke the editor when rename succeeds but syncing the intent directory fails", async () => {
  const root = await mkdtemp(join(tmpdir(), "bundle-sync-"));
  const store = await ServiceSettings.open(root, async () => {});
  const old = store.revision;
  const edit = vi.fn(async () => "applied");
  const replace = files.replaceJson;
  const writes = vi.spyOn(files, "replaceJson").mockImplementationOnce(async (path, data) => {
    await replace(path, data);
    return false;
  });
  try {
    await expect(store.commitDomain(old, edit, target)).rejects.toThrow();
    expect(edit).not.toHaveBeenCalled();
    expect(store.revision).toBe(old);
    const disk = await ServiceSettings.readOnly(root);
    try {
      expect(disk.revision).toBe(old);
      expect(disk.pendingBundle).toBeUndefined();
    } finally { await disk.dispose(); }
  } finally {
    writes.mockRestore();
    await store.dispose();
    await rm(root, { recursive: true, force: true });
  }
});

it("does not overwrite the durable target after losing ownership during editing", async () => {
  const root = await mkdtemp(join(tmpdir(), "bundle-owner-"));
  let owned = true;
  const store = await ServiceSettings.open(root, async () => { if (!owned) throw Error("lost ownership"); });
  const old = store.revision;
  try {
    await store.commitDomain(old, async () => { owned = false; }, target);
    const disk = await ServiceSettings.readOnly(root);
    try {
      expect(disk.revision).not.toBe(old);
      expect(disk.pendingBundle).toEqual({ ...target, expectedRevision: disk.revision });
    } finally { await disk.dispose(); }
  } finally {
    await store.dispose();
    await rm(root, { recursive: true, force: true });
  }
});
