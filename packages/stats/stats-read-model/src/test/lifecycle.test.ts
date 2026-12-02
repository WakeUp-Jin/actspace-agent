import { expect, it, vi } from "vitest";
import { apply } from "../plugin.js";
import { manifest } from "../manifest.js";
import type { CordisContext } from "@actspace/cordis-adapter";

it("Host 生命周期提供读取模型，卸载时释放 Worker", async () => {
  const services = new Map<string, unknown>([
    ["actspace.host.session", { dataRoot: "/unused" }],
    ["session.runtime", {}],
  ]);
  const effects: (() => Promise<void>)[] = [];
  const provide = vi.fn((id: string, value: unknown) => services.set(id, value));
  const ctx = { get: (id: string) => services.get(id), provide, effect: (effect: () => () => Promise<void>) => effects.push(effect()) };
  apply(ctx as unknown as CordisContext);
  expect(manifest.behaviors[0]?.provides).toContain("stats.read-model");
  const service = services.get("stats.read-model") as { getHarnessStatus(): unknown };
  expect(service.getHarnessStatus()).toMatchObject({ phase: "idle", dataVersion: 0 });
  for (const dispose of effects) await dispose();
});
