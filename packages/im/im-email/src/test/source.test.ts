import { EventEmitter } from "node:events";
import { Readable } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { FetchMessageObject, ImapFlow } from "imapflow";
import type { SourceHost, SourceRuntimeAccount, OutboundReply } from "@actspace/shared";
import { EmailSource, imapOptions, configSchema, validWhitelist } from "../service.js";
const account: SourceRuntimeAccount = { id: "a", name: "Mail", config: { email: "me@example.org", imapHost: "imap.example.org", smtpHost: "smtp.example.org" }, secret: "example" };
const now = Date.parse("2026-12-04T10:00:00Z");
function mail(uid = 1): FetchMessageObject {
  return { seq: uid, uid, internalDate: new Date(now - 1000), envelope: { from: [{ address: "friend@example.org", name: "Friend" }], subject: "Hi", messageId: "<original@example.org>" }, headers: Buffer.from("References: <root@example.org>\r\n"), bodyStructure: { type: "text/plain", part: "1" } };
}
function setup() {
  const state = new Map<string, unknown>();
  const host: SourceHost = { receive: vi.fn(async () => "stored"), report: vi.fn(), state: { get: vi.fn(async key => state.get(key) as never), set: vi.fn(async (key, value) => { state.set(key, value); }), delete: vi.fn() }, configuration: () => ({ accounts: [account], subscriptions: [
    { id: "one", spaceId: "s", name: "one", account: "a", filter: { senders: ["friend@example.org"] }, replyAllowed: true },
    { id: "two", spaceId: "s2", name: "two", account: "a", filter: { senders: ["other@example.org"] }, replyAllowed: true },
  ] }), onConfigurationChange: () => vi.fn() };
  const client = Object.assign(new EventEmitter(), {
    connect: vi.fn(async () => {}), mailboxOpen: vi.fn(async () => ({ uidValidity: 9n })), noop: vi.fn(async () => {}),
    search: vi.fn(async () => [1]), fetchOne: vi.fn(async uid => mail(Number(uid))),
    download: vi.fn(async () => ({ meta: { charset: "utf-8" }, content: Readable.from([Buffer.from("你好，正文")]) })),
    close: vi.fn(() => { client.emit("close"); }),
  });
  const smtp = { verify: vi.fn(async () => true as const), sendMail: vi.fn(async () => ({ accepted: ["friend@example.org"] })), close: vi.fn() };
  const source = new EmailSource({ imap: () => client as unknown as ImapFlow, smtp: () => smtp, now: () => now });
  return { host, state, source, client, smtp };
}
async function flush() { for (let i = 0; i < 40; i++) await Promise.resolve(); }
afterEach(() => vi.useRealTimers());
describe("Email source", () => {
  it("checks addresses, server ports and the whitelist without touching the network on save", () => {
    const s = setup();
    const fields = { config: account.config, filter: { senders: ["friend@example.org"] } };
    expect(s.source.validateChannel(fields)).toBeUndefined();
    expect(s.source.validateChannel({ ...fields, config: { ...account.config, email: "bad" } })).toContain("邮箱");
    for (const patch of [{ imapPort: 65536 }, { smtpPort: 0 }, { smtpPort: 465.5 }]) {
      expect(s.source.validateChannel({ ...fields, config: { ...account.config, ...patch } })).toContain("端口");
    }
    expect(s.source.validateChannel({ ...fields, filter: { senders: ["invalid"] } })).toContain("白名单");
    expect(s.client.connect).not.toHaveBeenCalled();
  });

  it("requires a nonempty valid whitelist before connecting, fixes IMAP ID and supports NOOP fallback", async () => {
    const s = setup();
    expect(configSchema.filter.find(f => f.key === "senders")?.required).toBe(true);
    expect(validWhitelist({ senders: [] })).toBe(false);
    expect(validWhitelist({ senders: ["invalid"] })).toBe(false);
    expect(await s.source.test({ account, filter: { senders: [] } })).toMatchObject({ ok: false });
    expect(s.client.connect).not.toHaveBeenCalled();
    expect(imapOptions(account)).toMatchObject({ clientInfo: { name: "ActSpace", version: "1.0.0", vendor: "ActSpace" }, missingIdleCommand: "NOOP", maxIdleTime: 60_000 });
    expect(await s.source.test({ account: { ...account, config: { ...account.config, authType: "oauth" } }, filter: { senders: ["friend@example.org"] } })).toMatchObject({ ok: false, message: expect.stringContaining("OAuth") });
    expect(await s.source.test({ account, filter: { senders: ["friend@example.org"] } })).toMatchObject({ ok: true });
    expect(s.smtp.verify).toHaveBeenCalled();
  });

  it("filters outsiders, automated mail, own messages and mail older than 24 hours; routes by subscription", async () => {
    const s = setup();
    const text = vi.fn(async () => "body");
    const other = mail(); other.envelope!.from = [{ address: "stranger@example.org" }];
    expect(await s.source.receive(s.host, account, "9", other, text)).toBe("filtered");
    const auto = mail(); auto.headers = Buffer.from("Auto-Submitted: auto-replied\r\n");
    expect(await s.source.receive(s.host, account, "9", auto, text)).toBe("filtered");
    const own = mail(); own.envelope!.from = [{ address: "me@example.org" }];
    expect(await s.source.receive(s.host, account, "9", own, text)).toBe("filtered");
    const old = mail(); old.internalDate = new Date(now - 86_400_001);
    expect(await s.source.receive(s.host, account, "9", old, text)).toBe("filtered");
    expect(text).not.toHaveBeenCalled();
    expect(await s.source.receive(s.host, account, "9", mail(), text)).toBe("stored");
    expect(s.host.receive).toHaveBeenCalledWith(expect.objectContaining({ subscriptionIds: ["one"], id: "email:a:9:1", conversation: "<root@example.org>", text: "Hi\n\nbody" }));
  });

  it("advances UID only after storage, resumes with UIDVALIDITY, and cancels cleanly", async () => {
    vi.useFakeTimers(); const s = setup();
    let accept!: () => void;
    vi.mocked(s.host.receive).mockImplementationOnce(() => new Promise(resolve => { accept = () => resolve("stored"); }));
    const stop = new AbortController(); const running = s.source.start(s.host, stop.signal); await flush();
    await vi.waitFor(() => expect(accept).toBeTypeOf("function"));
    expect(s.state.size).toBe(0);
    accept(); await flush();
    expect(s.state.get("cursor:a:INBOX:9")).toBe(1);
    expect(s.host.receive).toHaveBeenCalledWith(expect.objectContaining({ text: "Hi\n\n你好，正文" }));
    await vi.advanceTimersByTimeAsync(60_000); await flush();
    expect(s.client.search).toHaveBeenLastCalledWith(expect.objectContaining({ uid: "2:*" }), { uid: true });
    expect(s.host.receive).toHaveBeenCalledTimes(1);
    stop.abort(); await running;
    expect(s.client.close).toHaveBeenCalled(); expect(s.client.listenerCount("exists")).toBe(0); expect(vi.getTimerCount()).toBe(0);
  });

  it("reads HTML as inert text when no plain part exists and keeps filtered UID progress", async () => {
    const s = setup();
    s.client.fetchOne.mockImplementation(async uid => ({ ...mail(Number(uid)), bodyStructure: { type: "text/html", part: "2" } }));
    s.client.download.mockImplementation(async () => ({ meta: { charset: "utf-8" }, content: Readable.from([Buffer.from("<style>hide</style><p>Hello &amp; world</p><script>bad()</script>")]) }));
    const stop = new AbortController(); const running = s.source.start(s.host, stop.signal);
    await vi.waitFor(() => expect(s.host.receive).toHaveBeenCalled());
    expect(s.host.receive).toHaveBeenCalledWith(expect.objectContaining({ text: "Hi\n\nHello & world\n" }));
    stop.abort(); await running;
    const other = setup();
    other.client.fetchOne.mockImplementation(async uid => { const m = mail(Number(uid)); m.envelope!.from = [{ address: "outside@example.org" }]; return m; });
    const stop2 = new AbortController(); const running2 = other.source.start(other.host, stop2.signal);
    await vi.waitFor(() => expect(other.state.get("cursor:a:INBOX:9")).toBe(1));
    expect(other.host.receive).not.toHaveBeenCalled(); expect(other.client.download).not.toHaveBeenCalled();
    stop2.abort(); await running2;
  });

  it("retries an event after receive fails without skipping the UID", async () => {
    vi.useFakeTimers(); const s = setup();
    vi.mocked(s.host.receive).mockRejectedValueOnce(new Error("disk"));
    const stop = new AbortController(); const running = s.source.start(s.host, stop.signal); await flush();
    expect(s.state.size).toBe(0);
    await vi.advanceTimersByTimeAsync(10_000); await flush();
    expect(s.host.receive).toHaveBeenCalledTimes(2);
    expect(s.state.get("cursor:a:INBOX:9")).toBe(1);
    stop.abort(); await running;
  });

  it("persists reply IDs, sends thread headers, and reuses records across plugin instances", async () => {
    const s = setup(); const stop = new AbortController(); const running = s.source.start(s.host, stop.signal); await flush();
    const reply: OutboundReply = { replyId: "r", eventId: "e", subscriptionId: "one", conversation: "thread", account, text: "response", replyAddress: { to: "friend@example.org", subject: "Hi", messageId: "<original@example.org>", references: ["<root@example.org>"] } };
    await Promise.all([s.source.send(reply), s.source.send(reply)]); await s.source.send(reply);
    expect(s.smtp.sendMail).toHaveBeenCalledTimes(1);
    expect(s.smtp.sendMail).toHaveBeenCalledWith(expect.objectContaining({ inReplyTo: "<original@example.org>", references: ["<root@example.org>", "<original@example.org>"], messageId: expect.stringMatching(/^<actspace\.[a-f0-9]+@example.org>$/), headers: { "Auto-Submitted": "auto-replied" } }));
    stop.abort(); await running;
    const next = new EmailSource({ imap: () => s.client as unknown as ImapFlow, smtp: () => s.smtp, now: () => now });
    const stop2 = new AbortController(); const run2 = next.start(s.host, stop2.signal); await flush();
    await next.send(reply); expect(s.smtp.sendMail).toHaveBeenCalledTimes(1);
    stop2.abort(); await run2;
  });
});
