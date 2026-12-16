import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { SubscriptionRecord } from "@actspace/shared";
import { createSubscriptionService } from "../service.js";
import { subscriptionSecretId } from "../service-keys.js";
import { EMAIL_LIKE, event, fakeSource, FEISHU_LIKE, fixture, GITHUB_LIKE } from "./helpers.js";

const feishu = () => fakeSource("feishu", FEISHU_LIKE.schema, FEISHU_LIKE.extras);
const github = () => fakeSource("github", GITHUB_LIKE.schema, GITHUB_LIKE.extras);
const email = () => fakeSource("email", EMAIL_LIKE.schema, EMAIL_LIKE.extras);
const bot = { kind: "feishu", config: { appId: "cli_a1b2c3d4e5" }, secret: "app-secret" };

describe("channel save and managed subscriptions (V1-07 第 4、5 节)", () => {
  it("checks the public fields locally before publishing a channel or replacing its credential", async () => {
    const f = await fixture();
    try {
      const source = feishu();
      const validateChannel = vi.fn((): string | undefined => undefined);
      f.service.registerSource({ ...source.registration, plugin: { ...source.registration.plugin, validateChannel } });
      const initial = await f.service.saveChannel({ ...bot, spaceId: "spc_one" });
      expect(validateChannel).toHaveBeenCalledWith({ config: bot.config, filter: {} });
      expect(source.test).not.toHaveBeenCalled();
      const before = new Map(f.secretValues);
      validateChannel.mockReturnValue("请检查账号格式");
      await expect(f.service.saveChannel({ ...bot, id: initial.id, secret: "replacement", spaceId: "spc_two" }))
        .rejects.toMatchObject({ code: "INVALID_ARGUMENT", message: "请检查账号格式" });
      expect(f.secretValues).toEqual(before);
      expect((await f.service.listChannels())[0]?.spaceId).toBe("spc_one");
      expect(await f.service.list("spc_two")).toEqual([]);
      expect(source.host.configuration().subscriptions[0]?.spaceId).toBe("spc_one");
    } finally { await f.cleanup(); }
  });

  it("default Space only: one managed subscription that carries the channel's own filter", async () => {
    const f = await fixture();
    try {
      f.service.registerSource(feishu().registration);
      const channel = await f.service.saveChannel({ ...bot, spaceId: "spc_one", filter: { senders: ["ou_1"] } });
      expect(channel).toMatchObject({ kind: "feishu", spaceId: "spc_one", routes: {}, replyAllowed: true, hasSecret: true, filter: { senders: ["ou_1"] } });
      const subs = await f.service.list("spc_one");
      expect(subs).toHaveLength(1);
      expect(subs[0]).toMatchObject({ managedBy: channel.id, account: channel.id, source: "feishu", name: channel.name, enabled: true, replyAllowed: true, filter: { senders: ["ou_1"] } });
      expect(subs[0]!.filter).not.toHaveProperty("excludeChats");
      expect(await f.service.list("spc_two")).toEqual([]);
    } finally { await f.cleanup(); }
  });

  it("names it automatically: Feishu keeps the first 8 of the App ID, email and GitHub keep the whole value, an explicit name wins", async () => {
    const f = await fixture();
    try {
      f.service.registerSource(feishu().registration); f.service.registerSource(email().registration); f.service.registerSource(github().registration);
      const one = await f.service.saveChannel({ ...bot, spaceId: "spc_one" });
      expect(one.name).toBe("飞书 · cli_a1b2");
      const mail = await f.service.saveChannel({ kind: "email", config: { email: "me@qq.com" }, secret: "code", spaceId: "spc_one", filter: { senders: ["a@b.co"] } });
      expect(mail.name).toBe("邮件 · me@qq.com");
      const gh = await f.service.saveChannel({ kind: "github", config: { login: "WakeUp-Jin" }, secret: "tok", spaceId: "spc_one", filter: { repositories: ["a/b"] } });
      expect(gh.name).toBe("GitHub · WakeUp-Jin");
      const named = await f.service.saveChannel({ id: one.id, ...bot, name: "  客服机器人 ", spaceId: "spc_one" });
      expect(named.name).toBe("客服机器人");
      expect((await f.service.list("spc_one")).find(sub => sub.managedBy === one.id)!.name).toBe("客服机器人");
      // 名字空着就按现在的标识重新取，之后标识再改，界面一直带着存着的名字，名字就不会动。
      expect((await f.service.saveChannel({ id: one.id, ...bot, config: { appId: "cli_zzzzzzzzzz" }, name: " ", spaceId: "spc_one" })).name).toBe("飞书 · cli_zzzz");
    } finally { await f.cleanup(); }
  });

  it("Feishu: a group sent to another Space gets `chats` there and `excludeChats` on the default; removing it undoes both", async () => {
    const f = await fixture();
    try {
      f.service.registerSource(feishu().registration);
      const channel = await f.service.saveChannel({ ...bot, spaceId: "spc_one", routes: { chat_a: "spc_two" } });
      expect((await f.service.list("spc_one"))[0]).toMatchObject({ filter: { excludeChats: ["chat_a"] } });
      expect((await f.service.list("spc_one"))[0]!.filter).not.toHaveProperty("chats");
      expect((await f.service.list("spc_two"))[0]).toMatchObject({ managedBy: channel.id, filter: { chats: ["chat_a"] } });
      // Two groups to the same Space share its single managed subscription.
      await f.service.saveChannel({ id: channel.id, ...bot, spaceId: "spc_one", routes: { chat_a: "spc_two", chat_b: "spc_two", chat_c: "spc_three" } });
      expect(await f.service.list("spc_two")).toHaveLength(1);
      expect((await f.service.list("spc_two"))[0]!.filter.chats).toEqual(["chat_a", "chat_b"]);
      expect((await f.service.list("spc_three"))[0]!.filter.chats).toEqual(["chat_c"]);
      expect((await f.service.list("spc_one"))[0]!.filter.excludeChats).toEqual(["chat_a", "chat_b", "chat_c"]);
      await f.service.saveChannel({ id: channel.id, ...bot, spaceId: "spc_one", routes: {} });
      expect(await f.service.list("spc_two")).toEqual([]); expect(await f.service.list("spc_three")).toEqual([]);
      const [only] = await f.service.list("spc_one");
      expect(only!.filter).not.toHaveProperty("excludeChats");
    } finally { await f.cleanup(); }
  });

  it("a route to the default Space is the same as no route, and changing the default Space moves the one subscription", async () => {
    const f = await fixture();
    try {
      f.service.registerSource(feishu().registration);
      const channel = await f.service.saveChannel({ ...bot, spaceId: "spc_one", routes: { chat_a: "spc_one" } });
      expect(channel.routes).toEqual({});
      expect(await f.service.list("spc_one")).toHaveLength(1);
      const moved = await f.service.saveChannel({ id: channel.id, ...bot, spaceId: "spc_two", routes: { chat_a: "spc_one" } });
      expect(moved.routes).toEqual({ chat_a: "spc_one" });
      expect((await f.service.list("spc_one"))[0]!.filter).toEqual({ chats: ["chat_a"] });
      expect((await f.service.list("spc_two"))[0]!.filter).toEqual({ excludeChats: ["chat_a"] });
      // A route that now equals the new default is dropped.
      const same = await f.service.saveChannel({ id: channel.id, ...bot, spaceId: "spc_one" });
      expect(same.routes).toEqual({});
      expect(await f.service.list("spc_two")).toEqual([]);
      expect(await f.service.list("spc_one")).toHaveLength(1);
    } finally { await f.cleanup(); }
  });

  it("keeps the managed subscription's id and counts at most one per Space when saved repeatedly", async () => {
    const f = await fixture();
    try {
      f.service.registerSource(feishu().registration);
      const channel = await f.service.saveChannel({ ...bot, spaceId: "spc_one" });
      const first = (await f.service.list("spc_one"))[0]!;
      await f.service.saveChannel({ id: channel.id, ...bot, spaceId: "spc_one", replyAllowed: false });
      const after = await f.service.list("spc_one");
      expect(after).toHaveLength(1);
      expect(after[0]).toMatchObject({ id: first.id, createdAt: first.createdAt, replyAllowed: false });
    } finally { await f.cleanup(); }
  });

  it("GitHub: sends a repository to another Space and the default Space keeps the rest; all repositories sent away means no default subscription", async () => {
    const f = await fixture();
    try {
      f.service.registerSource(github().registration);
      const base = { kind: "github", config: { login: "octo" }, secret: "tok", spaceId: "spc_one" };
      const channel = await f.service.saveChannel({ ...base, filter: { repositories: ["a/x", "a/y"] }, routes: { "a/x": "spc_two" } });
      expect((await f.service.list("spc_one"))[0]!.filter.repositories).toEqual(["a/y"]);
      expect((await f.service.list("spc_two"))[0]!.filter.repositories).toEqual(["a/x"]);
      await f.service.saveChannel({ id: channel.id, ...base, filter: { repositories: ["a/x", "a/y"] }, routes: { "a/x": "spc_two", "a/y": "spc_two" } });
      expect(await f.service.list("spc_one")).toEqual([]);
      expect((await f.service.list("spc_two"))[0]!.filter.repositories).toEqual(["a/x", "a/y"]);
      // A route for a repository that is no longer in the list is dropped when saving.
      const trimmed = await f.service.saveChannel({ id: channel.id, ...base, filter: { repositories: ["a/y"] }, routes: { "a/x": "spc_two", "a/y": "spc_two" } });
      expect(trimmed.routes).toEqual({ "a/y": "spc_two" });
      expect((await f.service.list("spc_two"))[0]!.filter.repositories).toEqual(["a/y"]);
    } finally { await f.cleanup(); }
  });

  it("refuses routes on sources that cannot route, an unknown or archived target, a missing Space and a changed kind", async () => {
    const f = await fixture();
    try {
      f.service.registerSource(email().registration); f.service.registerSource(feishu().registration); f.service.registerSource(fakeSource().registration);
      const mail = { kind: "email", config: { email: "me@qq.com" }, secret: "code", spaceId: "spc_one", filter: { senders: ["a@b.co"] } };
      await expect(f.service.saveChannel({ ...mail, routes: { x: "spc_two" } })).rejects.toThrow("不能单独指定");
      await expect(f.service.saveChannel({ ...mail, spaceId: "" })).rejects.toThrow("先选消息送到哪个 Space");
      await expect(f.service.saveChannel({ ...mail, spaceId: "not-a-space" })).rejects.toMatchObject({ code: "INVALID_ARGUMENT" });
      await expect(f.service.saveChannel({ kind: "fake", config: {}, spaceId: "spc_one" })).rejects.toThrow("不是渠道类来源");
      await expect(f.service.saveChannel({ ...mail, id: "acc_missing" })).rejects.toMatchObject({ code: "NOT_FOUND" });
      const saved = await f.service.saveChannel(mail);
      await expect(f.service.saveChannel({ ...bot, id: saved.id, spaceId: "spc_one" })).rejects.toThrow("来源种类不能改");
      await f.service.setSpaceArchived("spc_two", true);
      await expect(f.service.saveChannel({ ...bot, spaceId: "spc_two" })).rejects.toMatchObject({ code: "ARCHIVED" });
      await expect(f.service.saveChannel({ ...bot, spaceId: "spc_one", routes: { chat_a: "spc_two" } })).rejects.toMatchObject({ code: "ARCHIVED" });
      expect((await f.service.listChannels()).map(channel => channel.kind)).toEqual(["email"]);
    } finally { await f.cleanup(); }
  });

  it("keeps the old secret when none is given and puts it back when the write fails or a required credential is cleared", async () => {
    const f = await fixture();
    try {
      f.service.registerSource(feishu().registration);
      const channel = await f.service.saveChannel({ ...bot, spaceId: "spc_one" });
      const key = subscriptionSecretId("account", channel.id);
      await f.service.saveChannel({ id: channel.id, kind: "feishu", config: bot.config, spaceId: "spc_one" });
      expect(f.secretValues.get(key)).toBe("app-secret");
      await expect(f.service.saveChannel({ id: channel.id, kind: "feishu", config: bot.config, secret: "", spaceId: "spc_one" })).rejects.toThrow();
      expect(f.secretValues.get(key)).toBe("app-secret");
      vi.spyOn(f.secrets, "writeConfig").mockRejectedValueOnce(new Error("disk full"));
      await expect(f.service.saveChannel({ id: channel.id, kind: "feishu", config: bot.config, secret: "replacement", spaceId: "spc_one" })).rejects.toThrow();
      expect(f.secretValues.get(key)).toBe("app-secret");
    } finally { await f.cleanup(); }
  });
});

describe("channel status (V1-07 第 6.2 节)", () => {
  it("is connecting until the source reports, then follows the account's health, and error reasons never carry the credential", async () => {
    const f = await fixture();
    try {
      const source = feishu(); f.service.registerSource(source.registration);
      const channel = await f.service.saveChannel({ ...bot, spaceId: "spc_one" });
      await vi.waitFor(() => expect(source.hosts.length).toBe(1));
      source.host.report({ state: "connecting", accountId: channel.id });
      expect((await f.service.listChannels())[0]!.status).toEqual({ state: "connecting" });
      source.host.report({ state: "connected", accountId: channel.id });
      expect((await f.service.listChannels())[0]!.status).toEqual({ state: "connected" });
      source.host.report({ state: "error", accountId: channel.id, reason: "login rejected app-secret" });
      const status = (await f.service.listChannels())[0]!.status;
      expect(status.state).toBe("error");
      expect(status.reason).toBe("login rejected [redacted]");
      // The managed subscription shows the same health in its Space.
      expect((await f.service.list("spc_one"))[0]!.status).toMatchObject({ state: "error" });
    } finally { await f.cleanup(); }
  });

  it("is idle without a default Space, space-archived while the default Space is archived, and error when the source is not loaded", async () => {
    const f = await fixture();
    try {
      const unregister = f.service.registerSource(feishu().registration);
      const channel = await f.service.saveChannel({ ...bot, spaceId: "spc_one" });
      await f.service.setSpaceArchived("spc_one", true);
      expect((await f.service.listChannels())[0]!.status).toEqual({ state: "space-archived" });
      expect((await f.service.list("spc_one"))[0]!.status.state).toBe("stopped");
      await f.service.setSpaceArchived("spc_one", false);
      expect((await f.service.listChannels())[0]!.status.state).not.toBe("space-archived");
      unregister();
      const status = (await f.service.listChannels())[0]!.status;
      expect(status.state).toBe("error"); expect(status.reason).toContain("没有装载");
      await f.service.forgetSpace("spc_one");
      expect((await f.service.listChannels())[0]).toMatchObject({ id: channel.id, status: { state: "idle" } });
      expect((await f.service.listChannels())[0]).not.toHaveProperty("spaceId");
    } finally { await f.cleanup(); }
  });
});

describe("forgetSpace and startup alignment (V1-07 第 4.3 节)", () => {
  it("deleting the default Space clears the channel's Space (idle) and removes every managed subscription; the account stays", async () => {
    const f = await fixture();
    try {
      f.service.registerSource(feishu().registration);
      const channel = await f.service.saveChannel({ ...bot, spaceId: "spc_one", routes: { chat_a: "spc_two" } });
      await f.service.forgetSpace("spc_one");
      const [after] = await f.service.listChannels();
      expect(after).toMatchObject({ id: channel.id, status: { state: "idle" }, routes: { chat_a: "spc_two" }, hasSecret: true });
      expect(after).not.toHaveProperty("spaceId");
      expect(await f.service.list("spc_two")).toEqual([]);
      // Picking a default Space again brings back the subscriptions, routes included.
      await f.service.saveChannel({ id: channel.id, ...bot, spaceId: "spc_three", routes: after!.routes });
      expect((await f.service.list("spc_two"))[0]!.filter.chats).toEqual(["chat_a"]);
    } finally { await f.cleanup(); }
  });

  it("deleting a routed Space drops just those routes and the default subscription stops excluding them", async () => {
    const f = await fixture();
    try {
      f.service.registerSource(feishu().registration);
      const channel = await f.service.saveChannel({ ...bot, spaceId: "spc_one", routes: { chat_a: "spc_two", chat_b: "spc_three" } });
      await f.service.forgetSpace("spc_two");
      const [after] = await f.service.listChannels();
      expect(after).toMatchObject({ id: channel.id, spaceId: "spc_one", routes: { chat_b: "spc_three" } });
      expect((await f.service.list("spc_one"))[0]!.filter.excludeChats).toEqual(["chat_b"]);
      expect((await f.service.list("spc_three"))[0]!.filter.chats).toEqual(["chat_b"]);
      expect(await f.secrets.readConfig("spc_two")).toBeUndefined();
    } finally { await f.cleanup(); }
  });

  it("restores a managed subscription that was deleted by hand when the service restarts", async () => {
    const f = await fixture(); let next: ReturnType<typeof createSubscriptionService> | undefined;
    try {
      f.service.registerSource(feishu().registration);
      const channel = await f.service.saveChannel({ ...bot, spaceId: "spc_one", routes: { chat_a: "spc_two" } });
      await f.service.dispose();
      const data = await f.secrets.readConfig("spc_two") as { subscriptions: SubscriptionRecord[] };
      await f.secrets.writeConfig("spc_two", { ...data, subscriptions: [] });
      next = createSubscriptionService(f.options);
      const source = feishu(); next.registerSource(source.registration);
      await next.open();
      const restored = await next.list("spc_two");
      expect(restored).toHaveLength(1);
      expect(restored[0]).toMatchObject({ managedBy: channel.id, filter: { chats: ["chat_a"] } });
      expect(source.host.configuration().subscriptions.map(sub => sub.spaceId).sort()).toEqual(["spc_one", "spc_two"]);
    } finally { await next?.dispose(); await f.cleanup(); }
  });

  it("aligns when the source registers after the service opened, and not before (the source decides how to split)", async () => {
    const f = await fixture(); let next: ReturnType<typeof createSubscriptionService> | undefined;
    try {
      f.service.registerSource(feishu().registration);
      await f.service.saveChannel({ ...bot, spaceId: "spc_one", routes: { chat_a: "spc_two" } });
      await f.service.dispose();
      await f.secrets.writeConfig("spc_one", { schemaVersion: 1, archived: false, subscriptions: [], proposals: [] });
      next = createSubscriptionService(f.options);
      await next.open();
      expect(await next.list("spc_one")).toEqual([]);
      next.registerSource(feishu().registration);
      await next.listChannels();
      expect((await next.list("spc_one"))[0]!.filter.excludeChats).toEqual(["chat_a"]);
    } finally { await next?.dispose(); await f.cleanup(); }
  });
});

describe("channel redelivery after a routing change", () => {
  it("keeps receipts when a room switches Spaces, including a restart without the old subscription", async () => {
    const f = await fixture(); let next: ReturnType<typeof createSubscriptionService> | undefined;
    try {
      const source = feishu(); f.service.registerSource(source.registration);
      const channel = await f.service.saveChannel({ ...bot, spaceId: "spc_one", routes: { room: "spc_two" } });
      const [one] = await f.service.list("spc_one");
      const [two] = await f.service.list("spc_two");
      const incoming = (sub: string, id: string) => event([sub], { id, account: channel.id });
      expect(await source.host.receive(incoming(two!.id, "first"))).toBe("stored");
      await f.service.flushPending();
      await f.service.saveChannel({ ...bot, id: channel.id, spaceId: "spc_one" });
      expect(await f.service.list("spc_two")).toEqual([]);
      expect(await source.host.receive(incoming(one!.id, "first"))).toBe("duplicate");
      expect((await f.service.list("spc_one"))[0]!.status.lastEventAt).toBeUndefined();
      expect(await source.host.receive(incoming(one!.id, "second"))).toBe("stored");
      await f.service.flushPending();
      await f.service.dispose();
      next = createSubscriptionService(f.options);
      const live = feishu(); next.registerSource(live.registration);
      await next.open();
      expect(await live.host.receive(incoming(one!.id, "first"))).toBe("duplicate");
      await next.saveChannel({ ...bot, id: channel.id, spaceId: "spc_three" });
      const [three] = await next.list("spc_three");
      expect(await live.host.receive(incoming(three!.id, "first"))).toBe("duplicate");
      expect(await live.host.receive(incoming(three!.id, "second"))).toBe("duplicate");
      expect(await live.host.receive(incoming(three!.id, "new"))).toBe("stored");
      await next.flushPending();
      expect(f.deliver.mock.calls.map(([request]) => request.spaceId)).toEqual(["spc_two", "spc_one", "spc_three"]);
    } finally { await next?.dispose(); await f.cleanup(); }
  });

  it("keeps accounts independent and releases a receipt only with the last stored copy", async () => {
    const f = await fixture();
    try {
      const source = feishu(); f.service.registerSource(source.registration);
      const shared = await f.service.saveChannel({ ...bot, spaceId: "spc_one", routes: { room: "spc_two", other: "spc_three" } });
      const other = await f.service.saveChannel({ ...bot, config: { appId: "other" }, spaceId: "spc_four" });
      const target = async (id: string) => (await f.service.list(id))[0]!.id;
      const explicit = [await target("spc_one"), await target("spc_two")];
      expect(await source.host.receive(event(explicit, { account: shared.id }))).toBe("stored");
      await f.service.flushPending();
      const retry = event([await target("spc_three")], { account: shared.id });
      expect(await source.host.receive(event([await target("spc_four")], { account: other.id }))).toBe("stored");
      await f.service.forgetSpace("spc_two");
      expect(await source.host.receive(retry)).toBe("duplicate");
      await f.service.saveChannel({ ...bot, id: shared.id, spaceId: "spc_three" });
      await f.service.forgetSpace("spc_one");
      expect(await source.host.receive(retry)).toBe("stored");
    } finally { await f.cleanup(); }
  });

  it("does not reserve a channel event id when the first append failed", async () => {
    const f = await fixture();
    try {
      const source = feishu(); f.service.registerSource(source.registration);
      const channel = await f.service.saveChannel({ ...bot, spaceId: "spc_one", routes: { room: "spc_two" } });
      const incoming = async (id: string) => event([(await f.service.list(id))[0]!.id], { account: channel.id });
      await mkdir(join(f.dataRoot, "spaces/spc_two/events.jsonl"));
      await expect(source.host.receive(await incoming("spc_two"))).rejects.toThrow();
      await f.service.saveChannel({ ...bot, id: channel.id, spaceId: "spc_one" });
      expect(await source.host.receive(await incoming("spc_one"))).toBe("stored");
      await f.service.flushPending();
      expect(f.deliver).toHaveBeenCalledTimes(1);
    } finally { await f.cleanup(); }
  });
});

describe("startup never migrates subscriptions", () => {
  it("leaves old files and credentials intact on open and source registration", async () => {
    const f = await fixture();
    const next = createSubscriptionService(f.options);
    try {
      await f.service.dispose();
      const legacy = join(f.dataRoot, "spaces/spc_one/subscriptions.json");
      await mkdir(join(f.dataRoot, "spaces/spc_one"), { recursive: true });
      const bytes = JSON.stringify({ schemaVersion: 1, subscriptions: [{ id: "old", account: "old" }], proposals: [] });
      await writeFile(legacy, bytes);
      f.secretValues.set(subscriptionSecretId("subscription", "old"), "sentinel");
      next.registerSource(feishu().registration);
      await next.open();
      expect(await next.list("spc_one")).toEqual([]);
      expect(await readFile(legacy, "utf8")).toBe(bytes);
      expect(f.secretValues.get(subscriptionSecretId("subscription", "old"))).toBe("sentinel");
      expect(await f.secrets.readConfig("global")).toBeUndefined();
    } finally { await next.dispose(); await f.cleanup(); }
  });
  it("keeps pending proposals when channel sources register", async () => {
    const f = await fixture();
    const next = createSubscriptionService(f.options);
    try {
      await f.service.dispose();
      await mkdir(join(f.dataRoot, "spaces/spc_one"), { recursive: true });
      const proposals = ["feishu", "hook"].map(source => ({ source, id: source, status: "pending" }));
      await f.secrets.writeConfig("spc_one", { schemaVersion: 1, archived: false, subscriptions: [], proposals });
      await next.open();
      next.registerSource(feishu().registration);
      next.registerSource(fakeSource("hook").registration);
      expect(await next.listProposals("spc_one")).toEqual(proposals);
    } finally { await next.dispose(); await f.cleanup(); }
  });
});

describe("Space interfaces refuse channels (V1-07 第 4.2、8 节)", () => {
  it("create refuses a channel source, update and delete refuse a managed subscription, with Chinese reasons", async () => {
    const f = await fixture();
    try {
      f.service.registerSource(feishu().registration);
      const channel = await f.service.saveChannel({ ...bot, name: "客服群", spaceId: "spc_one" });
      await expect(f.service.create("spc_one", { source: "feishu", name: "x", account: channel.id })).rejects.toThrow("设置 › 渠道");
      await expect(f.service.create("spc_one", { source: "feishu", name: "x" })).rejects.toMatchObject({ code: "INVALID_ARGUMENT" });
      const [managed] = await f.service.list("spc_one");
      await expect(f.service.update("spc_one", managed!.id, { enabled: false })).rejects.toThrow("这条订阅由渠道「客服群」管理，去 设置 › 渠道 里改");
      await expect(f.service.update("spc_one", managed!.id, { name: "other" })).rejects.toMatchObject({ code: "INVALID_ARGUMENT" });
      await expect(f.service.delete("spc_one", managed!.id)).rejects.toThrow("这条订阅由渠道「客服群」管理");
      expect(await f.service.list("spc_one")).toHaveLength(1);
      expect((await f.service.list("spc_one"))[0]).toMatchObject({ enabled: true, name: "客服群" });
    } finally { await f.cleanup(); }
  });

  it("propose refuses a channel source with the message written for the coordinator, and approval cannot create one either", async () => {
    const f = await fixture();
    try {
      f.service.registerSource(feishu().registration); f.service.registerSource(fakeSource("hook").registration);
      await expect(f.service.propose("spc_one", { source: "feishu", reason: "接飞书" })).rejects.toThrow(
        "飞书、邮件、GitHub 由用户在 设置 › 渠道 里接入，不能提议。请直接告诉用户去那里接入，并选好送到这个 Space。",
      );
      expect(await f.service.listProposals("spc_one")).toEqual([]);
      const ok = await f.service.propose("spc_one", { source: "hook", reason: "定时" });
      expect(ok.status).toBe("pending");
      await expect(f.service.decideProposal("spc_one", ok.id, { decision: "approve", subscription: { source: "feishu", name: "x" } })).rejects.toThrow();
    } finally { await f.cleanup(); }
  });
});

describe("routeTargets (V1-07 第 6.2 节)", () => {
  it("asks the source, filling in the saved secret when the channel is saved and none was typed", async () => {
    const f = await fixture();
    try {
      const routeTargets = vi.fn(async (account: { secret?: string }) => [{ key: "chat_a", label: account.secret ?? "no-secret" }]);
      f.service.registerSource(fakeSource("feishu", FEISHU_LIKE.schema, { ...FEISHU_LIKE.extras, routeTargets }).registration);
      const channel = await f.service.saveChannel({ ...bot, spaceId: "spc_one" });
      expect(await f.service.routeTargets({ kind: "feishu", account: { id: channel.id, name: "x", config: bot.config } })).toEqual([{ key: "chat_a", label: "app-secret" }]);
      // Typed credentials win, and an unsaved channel (empty id) never borrows a stored secret.
      expect(await f.service.routeTargets({ kind: "feishu", account: { id: channel.id, name: "x", config: bot.config, secret: "typed" } })).toEqual([{ key: "chat_a", label: "typed" }]);
      expect(await f.service.routeTargets({ kind: "feishu", account: { id: "", name: "x", config: bot.config } })).toEqual([{ key: "chat_a", label: "no-secret" }]);
    } finally { await f.cleanup(); }
  });

  it("passes the source's Chinese reason through with credentials removed, and refuses sources that cannot list targets", async () => {
    const f = await fixture();
    try {
      f.service.registerSource(fakeSource("feishu", FEISHU_LIKE.schema, { ...FEISHU_LIKE.extras, routeTargets: async account => { throw new Error(`没有读取群列表的权限 ${account.secret}`); } }).registration);
      f.service.registerSource(github().registration);
      await expect(f.service.routeTargets({ kind: "feishu", account: { id: "", name: "x", config: bot.config, secret: "typed-secret" } })).rejects.toThrow("没有读取群列表的权限 [redacted]");
      await expect(f.service.routeTargets({ kind: "github", account: { id: "", name: "x", config: {} } })).rejects.toThrow("不能列出");
      await expect(f.service.routeTargets({ kind: "nope", account: { id: "", name: "x", config: {} } })).rejects.toMatchObject({ code: "SOURCE_UNKNOWN" });
    } finally { await f.cleanup(); }
  });
});

describe("event delivery by managed subscription", () => {
  it("one event reaches exactly the Space whose managed subscription it names", async () => {
    const f = await fixture();
    try {
      const source = feishu(); f.service.registerSource(source.registration);
      const channel = await f.service.saveChannel({ ...bot, spaceId: "spc_one", routes: { chat_a: "spc_two" } });
      const [one] = await f.service.list("spc_one"); const [two] = await f.service.list("spc_two");
      const journal = (spaceId: string) => readFile(join(f.dataRoot, `spaces/${spaceId}/events.jsonl`), "utf8").catch(() => "");
      expect(await source.host.receive(event([two!.id], { account: channel.id }))).toBe("stored");
      await f.service.flushPending();
      expect(f.deliver.mock.calls.map(([request]) => request.spaceId)).toEqual(["spc_two"]);
      expect(await journal("spc_one")).toBe(""); expect(await journal("spc_two")).toContain("evt-1");
      expect(await source.host.receive(event([one!.id], { id: "evt-2", account: channel.id }))).toBe("stored");
      await f.service.flushPending();
      expect(f.deliver.mock.calls.map(([request]) => request.spaceId)).toEqual(["spc_two", "spc_one"]);
      expect(await journal("spc_one")).toContain("evt-2"); expect(await journal("spc_two")).not.toContain("evt-2");
    } finally { await f.cleanup(); }
  });
});
