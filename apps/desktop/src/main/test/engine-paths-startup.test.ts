import { expect, it, vi } from "vitest";

// ipc/native.ts registers the engine path handlers while the main process starts, and the startup budget
// (scripts/check-startup-budget.mjs) counts every script loaded before the composer is usable. The driver
// package is only needed once 设置 › 工具 asks for a path.
const driver = vi.hoisted(() => ({ loads: 0 }));
vi.mock("@actspace/engine-driver", () => {
  driver.loads += 1;
  return {
    inspectEnginePath: async (engine: string, root: string) => ({ custom: false, path: `${root}/${engine}` }),
    checkEngineCommand: async () => ({ available: true }),
  };
});

it("loads the engine driver when a path is first asked for, not when the handlers are registered", async () => {
  const { enginePaths } = await import("../engine-paths");
  const paths = enginePaths("/desktop", async () => undefined);
  expect(driver.loads).toBe(0);
  expect(await paths.get("codex")).toEqual({ custom: false, path: "/desktop/codex" });
  expect(await paths.select("claude-code")).toEqual({ canceled: true });
  expect(driver.loads).toBe(1);
});
