import { describe, expect, it, vi, afterEach } from "vitest";
import type { SourceHost, SourceConfiguration, SourceRuntimeAccount, OutboundReply } from "@actspace/shared";
import { FeishuSource, type FeishuConnection, type FeishuMessage } from "../service.js";

const account: SourceRuntimeAccount = { id: "a", name: "Bot", config: { appId: "app" }, secret: "example" };
function setup() {
  let config: SourceConfiguration = { accounts: [account], subscriptions: [
    { id: "one", spaceId: "s", name: "one", account: "a", filter: { chats: ["chat"], senders: ["human"] }, replyAllowed: true },
    { id: "two", spaceId: "s2", name: "two", account: "a", filter: { chats: ["other"] }, replyAllowed: true },
  ] };
  let change = () => {};
  const host: SourceHost = { receive: vi.fn(async () => "stored"), report: vi.fn(), state: { get: vi.fn(), set: vi.fn(), delete: vi.fn() }, configuration: () => config, onConfigurationChange: fn => { change = fn; return vi.fn(); } };
  let handler!: (event: FeishuMessage) => Promise<void>;
  const connection: FeishuConnection = { botId: vi.fn(async () => "bot"), start: vi.fn(async (h, report) => { handler = h; report(true); }), close: vi.fn(), reply: vi.fn(async () => "sent") };
  return { host, connection, handler: () => handler, change: (next: SourceConfiguration) => { config = next; change(); } };
}
function message(type = "p2p", mentions?: FeishuMessage["message"]["mentions"]): FeishuMessage {
  return { sender: { sender_type: "user", sender_id: { open_id: "human" } }, message: { message_id: "m", chat_id: "chat", chat_type: type, create_time: "1700000000000", message_type: "text", content: '{"text":"hello"}', mentions } };
}
async function flush() { for (let i = 0; i < 15; i++) await Promise.resolve(); }
afterEach(() => vi.useRealTimers());
describe("Feishu source", () => {
  it("accepts private and bot mentions, filters ordinary groups and mentions of other people, routes only matching subscriptions", async () => {
    const { host, connection } = setup();
    const source = new FeishuSource(() => connection);
    expect(await source.receive(host, account, "bot", message())).toBe("stored");
    expect(await source.receive(host, account, "bot", message("group", [{ id: { open_id: "bot" } }]))).toBe("stored");
    expect(await source.receive(host, account, "bot", message("group"))).toBe("filtered");
    expect(await source.receive(host, account, "bot", message("group", [{ id: { open_id: "other" } }]))).toBe("filtered");
    expect(host.receive).toHaveBeenCalledTimes(2);
    expect(host.receive).toHaveBeenLastCalledWith(expect.objectContaining({ id: "m", subscriptionIds: ["one"], sender: { id: "human", human: true } }));
    const own = message(); own.sender.sender_id = { open_id: "bot" };
    expect(await source.receive(host, account, "bot", own)).toBe("filtered");
    const image = message(); image.message.message_type = "image";
    await source.receive(host, account, "bot", image);
    expect(host.receive).toHaveBeenLastCalledWith(expect.objectContaining({ text: "[对方发来一张图片，现在收不到图片内容]" }));
  });

  it("waits for persistence normally and returns at 2 seconds when persistence is stuck", async () => {
    vi.useFakeTimers();
    const s = setup();
    const source = new FeishuSource(() => s.connection);
    const stop = new AbortController(); const running = source.start(s.host, stop.signal); await flush();
    let persist!: () => void;
    vi.mocked(s.host.receive).mockImplementation(() => new Promise(resolve => { persist = () => resolve("stored"); }));
    let returned = false;
    const normal = s.handler()(message()).then(() => { returned = true; });
    await flush(); expect(returned).toBe(false);
    persist(); await normal; expect(returned).toBe(true);
    returned = false;
    const stuck = s.handler()(message()).then(() => { returned = true; });
    await vi.advanceTimersByTimeAsync(1999); expect(returned).toBe(false);
    await vi.advanceTimersByTimeAsync(1); await stuck;
    expect(s.host.report).toHaveBeenCalledWith(expect.objectContaining({ state: "error", reason: expect.stringContaining("2 秒") }));
    persist(); stop.abort(); await running;
    expect(s.connection.close).toHaveBeenCalled(); expect(vi.getTimerCount()).toBe(0);
  });

  it("reports failed persistence without confirming stored", async () => {
    const s = setup(); const source = new FeishuSource(() => s.connection); const stop = new AbortController();
    const running = source.start(s.host, stop.signal); await flush();
    vi.mocked(s.host.receive).mockRejectedValue(new Error("disk"));
    await expect(s.handler()(message())).rejects.toThrow("保存失败");
    stop.abort(); await running;
  });

  it("reconciles account removal and cleans up listeners", async () => {
    const s = setup(); const source = new FeishuSource(() => s.connection); const stop = new AbortController();
    const running = source.start(s.host, stop.signal); await flush();
    s.change({ accounts: [], subscriptions: [] }); await flush();
    expect(s.connection.close).toHaveBeenCalled();
    stop.abort(); await running;
  });

  it("uses the same bounded platform UUID on reply retries", async () => {
    const s = setup(); const source = new FeishuSource(() => s.connection);
    const reply: OutboundReply = { replyId: "r", eventId: "m", subscriptionId: "one", conversation: "chat", account, text: "hello", replyAddress: { messageId: "m" } };
    await source.send(reply); await source.send(reply);
    const calls = vi.mocked(s.connection.reply).mock.calls;
    expect(calls[0]).toEqual(calls[1]); expect(calls[0][2]).toHaveLength(32);
    expect(await source.test({ filter: {} })).toMatchObject({ ok: false });
  });
});
