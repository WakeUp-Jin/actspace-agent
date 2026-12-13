import { addModels, ServiceSettings, type AddModels } from "@actspace/settings";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { onTestFinished } from "vitest";

export async function fixture(...entries: AddModels[]) {
  const root = await mkdtemp(join(tmpdir(), "route-"));
  const store = await ServiceSettings.open(root, async () => {});
  onTestFinished(async () => { await store.dispose(); await rm(root, { recursive: true, force: true }); });
  for (const entry of entries) await addModels(store, entry, store.revision);
  return store;
}
