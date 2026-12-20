import { expect, it, vi } from "vitest";
import type { SourceRuntimeAccount } from "@actspace/shared";

// Counts how often the SDK module is evaluated. With a static import in service.ts it would be evaluated while service.ts loads, before any call.
const sdk = vi.hoisted(() => ({ loads: 0, request: vi.fn() }));
vi.mock("@larksuiteoapi/node-sdk", () => {
  sdk.loads += 1;
  return { Client: class { request = sdk.request; }, WSClient: class {}, EventDispatcher: class {}, LoggerLevel: { fatal: 0 } };
});

const account: SourceRuntimeAccount = { id: "a", name: "Bot", config: { appId: "cli_x" }, secret: "example" };

it("loads the Feishu SDK on the first call that talks to Feishu, not when the plugin module loads", async () => {
  const { createFeishuSource } = await import("../service.js");
  const source = createFeishuSource();
  // Answers that need no network do not load it either.
  expect(await source.test({ filter: {} })).toMatchObject({ ok: false });
  await expect(source.routeTargets({ ...account, config: {} })).rejects.toThrow("请填写飞书 App ID 和 App Secret。");
  expect(sdk.loads).toBe(0);

  sdk.request.mockResolvedValue({ code: 0, data: { items: [{ chat_id: "oc_1", name: "产品群" }] } });
  expect(await source.routeTargets(account)).toEqual([{ key: "oc_1", label: "产品群" }]);
  expect(sdk.loads).toBe(1);
});
