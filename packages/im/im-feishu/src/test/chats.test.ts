import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SourceRuntimeAccount } from "@actspace/shared";

// The real SDK client is replaced so the group list paging and the permission errors run through the production connection code.
const request = vi.hoisted(() => vi.fn());
vi.mock("@larksuiteoapi/node-sdk", () => ({
  Client: class { request = request; im = { message: { reply: vi.fn() } }; },
  WSClient: class { start = vi.fn(); close = vi.fn(); },
  EventDispatcher: class { register() { return this; } },
  LoggerLevel: { fatal: 0 },
}));
const { createFeishuSource } = await import("../service.js");

const account: SourceRuntimeAccount = { id: "a", name: "Bot", config: { appId: "cli_x" }, secret: "example" };
const PERMISSION = "没有读取群列表的权限。到飞书开放平台给应用加上「获取群组信息」权限，再点刷新。";
const chatPage = (items: { chat_id: string; name?: string }[], next?: string) => ({ code: 0, data: { items, has_more: Boolean(next), ...(next ? { page_token: next } : {}) } });
const bot = { code: 0, bot: { open_id: "ou_bot", app_name: "客服助手" } };
beforeEach(() => { request.mockReset(); });

describe("Feishu group list", () => {
  it("joins every page of GET /open-apis/im/v1/chats and labels a group without a name by its id", async () => {
    request.mockResolvedValueOnce(chatPage([{ chat_id: "oc_1", name: "产品群" }], "t2")).mockResolvedValueOnce(chatPage([{ chat_id: "oc_2" }, { chat_id: "oc_3", name: "测试群" }]));
    expect(await createFeishuSource().routeTargets(account)).toEqual([{ key: "oc_1", label: "产品群" }, { key: "oc_2", label: "oc_2" }, { key: "oc_3", label: "测试群" }]);
    expect(request).toHaveBeenCalledTimes(2);
    expect(request.mock.calls[0]![0]).toMatchObject({ method: "GET", url: "/open-apis/im/v1/chats", params: { page_size: 100 } });
    expect(request.mock.calls[0]![0].params).not.toHaveProperty("page_token");
    expect(request.mock.calls[1]![0].params).toMatchObject({ page_token: "t2" });
  });

  it("stops at a page limit even if the platform keeps saying there is more", async () => {
    request.mockResolvedValue(chatPage([{ chat_id: "oc_1", name: "群" }], "again"));
    const targets = await createFeishuSource().routeTargets(account);
    expect(request.mock.calls.length).toBeLessThanOrEqual(20);
    expect(targets.length).toBe(request.mock.calls.length);
  });

  it("reports the missing permission in words the user can act on, whether Feishu answers with a code or an HTTP error", async () => {
    request.mockResolvedValueOnce({ code: 99991672, msg: "Access denied. One of the following scopes is required: [im:chat:readonly]" });
    await expect(createFeishuSource().routeTargets(account)).rejects.toThrow(PERMISSION);
    request.mockRejectedValueOnce(Object.assign(new Error("Request failed with status code 400"), { response: { data: { code: 99991672, msg: "Access denied" } } }));
    await expect(createFeishuSource().routeTargets(account)).rejects.toThrow(PERMISSION);
  });

  it("gives a plain retry message for other failures without leaking the platform's text", async () => {
    request.mockRejectedValueOnce(new Error("socket hang up app-secret"));
    await expect(createFeishuSource().routeTargets(account)).rejects.toThrow("读取群列表失败，请稍后再点刷新。");
    request.mockResolvedValueOnce({ code: 1234, msg: "internal app-secret" });
    await expect(createFeishuSource().routeTargets(account)).rejects.not.toThrow("app-secret");
  });

  it("test reads the app name from bot/v3/info and counts the groups, in one info request", async () => {
    request.mockImplementation(async (payload: { url: string }) => payload.url.includes("bot/v3/info") ? bot : chatPage([{ chat_id: "oc_1", name: "a" }, { chat_id: "oc_2", name: "b" }, { chat_id: "oc_3", name: "c" }]));
    expect(await createFeishuSource().test({ filter: {}, account })).toEqual({ ok: true, message: "连接正常，机器人「客服助手」在 3 个群里" });
    expect(request.mock.calls.filter(([payload]) => payload.url.includes("bot/v3/info"))).toHaveLength(1);
  });

  it("test still passes with only the app name when the group list is not allowed", async () => {
    request.mockImplementation(async (payload: { url: string }) => payload.url.includes("bot/v3/info") ? bot : { code: 99991672 });
    expect(await createFeishuSource().test({ filter: {}, account })).toEqual({ ok: true, message: "连接正常，机器人「客服助手」" });
  });
});
