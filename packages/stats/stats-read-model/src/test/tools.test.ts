import { expect, it, vi } from "vitest";
import type { CordisContext } from "@actspace/cordis-adapter";
import type { ToolRuntimeContract } from "@actspace/tool-runtime";
import { apply } from "../tools.js";

it("只读查询将页面筛选原样交给 Host 服务，卸载只释放工具", async () => {
  let registration: Parameters<ToolRuntimeContract["register"]>[0] | undefined;
  const queryHarnessStats = vi.fn(async input => ({ requestId: input.requestId, kind: input.kind, data: { kind: input.kind, value: {} } }));
  const drain = vi.fn();
  const dispose = vi.fn(async () => {});
  const effects: (() => Promise<void>)[] = [];
  const services = new Map<string, unknown>([
    ["stats.read-model", { queryHarnessStats }],
    ["tools.runtime", { register: (value: typeof registration) => { registration = value; return { beginDrain: drain, dispose }; } }],
  ]);
  apply({ get: (id: string) => services.get(id), effect: (fn: () => () => Promise<void>) => effects.push(fn()) } as unknown as CordisContext);
  const args = { kind: "versions", filter: { range: "week", sessionKind: "harness-engineer", revision: "main@3" }, compare: { from: "main@2", to: "main@3" } };
  const result = await registration!.executor.execute(args, {} as never);
  expect(queryHarnessStats).toHaveBeenCalledWith({ ...args, requestId: expect.any(String) });
  expect(registration!.definition.effects).toEqual([]);
  expect(result.status).toBe("completed");
  for (const release of effects) await release();
  expect(drain).toHaveBeenCalledOnce();
  expect(dispose).toHaveBeenCalledOnce();
});
