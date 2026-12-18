import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SubscriptionChange } from "@actspace/shared";
import { formatExternalEvent } from "../texts.js";
import { createSubscriptionService } from "../service.js";
import { subscriptionSecretId } from "../service-keys.js";
import { event, fakeSource, FEISHU_LIKE, fixture } from "./helpers.js";

afterEach(() => vi.useRealTimers());

describe("subscription list invalidation", () => {
  it("signals successful create, edit and delete to the owning Space without sending any configuration", async () => {
    const f = await fixture();
    try {
      const source = fakeSource("hook"); f.service.registerSource(source.registration);
      const changes: SubscriptionChange[] = [];
      const other: SubscriptionChange[] = [];
      f.service.observe("spc_one", change => changes.push(change));
      f.service.observe("spc_two", change => other.push(change));
      const sub = await f.service.create("spc_one", { source: "hook", name: "Hook", enabled: false });
      await expect(f.service.update("spc_one", sub.id, { name: " " })).rejects.toMatchObject({ code: "INVALID_ARGUMENT" });
      await f.service.update("spc_one", sub.id, { name: "Renamed" });
      await f.service.delete("spc_one", sub.id);
      expect(changes.filter(change => change.type === "list-changed")).toEqual(Array(3).fill({ type: "list-changed" }));
      expect(other).toEqual([]);
    } finally { await f.cleanup(); }
  });

  it("invalidates both Spaces when a channel moves", async () => {
    const f = await fixture();
    try {
      const source = fakeSource("chan", FEISHU_LIKE.schema, FEISHU_LIKE.extras); f.service.registerSource(source.registration);
      const config = { kind: "chan", config: { appId: "cli_shared" } };
      const channel = await f.service.saveChannel({ ...config, secret: "not-public", spaceId: "spc_one" });
      const affected: string[] = [];
      for (const id of ["spc_one", "spc_two"]) {
        f.service.observe(id, change => { if (change.type === "list-changed") affected.push(id); });
      }
      await f.service.saveChannel({ ...config, id: channel.id, spaceId: "spc_two" });
      expect(affected.sort()).toEqual(["spc_one", "spc_two"]);
    } finally { await f.cleanup(); }
  });
});

describe("subscription endpoint", () => {
  it("reads the source's live local address into the view without any secret, and drops it when disabled", async () => {
    const f = await fixture();
    try {
      const source = fakeSource("hook"); f.service.registerSource(source.registration);
      let address: string | undefined;
      source.registration.plugin.endpoint = () => address;
      const sub = await f.service.create("spc_one", { source: "hook", name: "Hook" });
      expect((await f.service.list("spc_one"))[0]).not.toHaveProperty("endpoint");
      address = "http://127.0.0.1:4318/webhook/" + "a".repeat(48);
      const view = (await f.service.list("spc_one"))[0]!;
      expect(view.endpoint).toBe(address);
      expect(JSON.stringify(view)).not.toMatch(/secret"?:"/i);
      await f.service.update("spc_one", sub.id, { enabled: false });
      expect((await f.service.list("spc_one"))[0]).not.toHaveProperty("endpoint");
    } finally { await f.cleanup(); }
  });

  it("leaves the address out for sources that do not listen and when the source throws", async () => {
    const f = await fixture();
    try {
      const plain = fakeSource("plain"); f.service.registerSource(plain.registration);
      const broken = fakeSource("broken"); f.service.registerSource(broken.registration);
      broken.registration.plugin.endpoint = () => { throw new Error("boom"); };
      await f.service.create("spc_one", { source: "plain", name: "A" });
      await f.service.create("spc_one", { source: "broken", name: "B" });
      for (const view of await f.service.list("spc_one")) expect(view).not.toHaveProperty("endpoint");
    } finally { await f.cleanup(); }
  });
});

describe("durable external events", () => {
  it("restores the last stored timestamp for each matching subscription even after disabling it", async () => {
    const f = await fixture();
    let recovered: ReturnType<typeof createSubscriptionService> | undefined;
    try {
      const source = fakeSource(); f.service.registerSource(source.registration);
      const first = await f.service.create("spc_one", { source: "fake", name: "A" });
      const second = await f.service.create("spc_one", { source: "fake", name: "B" });
      await f.service.create("spc_one", { source: "fake", name: "C" });
      const shared = event([first.id, second.id]);
      const last = event([first.id], { id: "evt-2", at: "2026-12-04T01:02:03Z" });
      expect(await source.host.receive(shared)).toBe("stored");
      expect(await source.host.receive(last)).toBe("stored");
      await f.service.flushPending();
      await f.service.update("spc_one", second.id, { enabled: false });
      await f.service.dispose();

      recovered = createSubscriptionService(f.options);
      const live = fakeSource(); recovered.registerSource(live.registration);
      await recovered.open();
      expect(await live.host.receive(shared)).toBe("duplicate");
      await recovered.flushPending();
      const subscriptions = await recovered.list("spc_one");
      expect(subscriptions.map((item) => item.status.lastEventAt)).toEqual([last.at, shared.at, undefined]);
      expect(subscriptions[1]?.status.state).toBe("disabled");
      expect(f.deliver).toHaveBeenCalledTimes(2);
    } finally { await recovered?.dispose(); await f.cleanup(); }
  });

  it("acknowledges only durable storage and deduplicates concurrent ids per subscription", async () => {
    const f = await fixture();
    try {
      const source = fakeSource(); f.service.registerSource(source.registration);
      const subscription = await f.service.create("spc_one", { source: "fake", name: "Inbox" });
      const results = await Promise.all([source.host.receive(event([subscription.id])), source.host.receive(event([subscription.id]))]);
      expect(results).toEqual(["stored", "duplicate"]);
      await f.service.flushPending();
      expect(f.deliver).toHaveBeenCalledTimes(1);
      expect(f.deliver.mock.calls[0]![0]).toMatchObject({ kind: "external", event: { text: "hello" } });
      const delivered = f.deliver.mock.calls[0]![0];
      if (delivered.kind !== "external") throw new Error("Expected external delivery");
      expect(delivered.text).toBe(formatExternalEvent("fake", "Inbox", delivered.event));
      const lines = (await readFile(join(f.dataRoot, "spaces/spc_one/events.jsonl"), "utf8")).trim().split("\n").map(line => JSON.parse(line));
      expect(lines.map(line => line.record.stage)).toEqual(["stored", "delivered"]);
      expect(lines[0].checksum).toHaveLength(64);
    } finally { await f.cleanup(); }
  });

  it("does not return stored or deliver when appending the event fails", async () => {
    const f = await fixture();
    try {
      const source = fakeSource(); f.service.registerSource(source.registration);
      const subscription = await f.service.create("spc_one", { source: "fake", name: "Inbox" });
      await mkdir(join(f.dataRoot, "spaces/spc_one/events.jsonl"));
      await expect(source.host.receive(event([subscription.id]))).rejects.toThrow();
      await f.service.flushPending();
      expect(f.deliver).not.toHaveBeenCalled();
    } finally { await f.cleanup(); }
  });

  it("returns stored without waiting for Space delivery, then recovers after restart", async () => {
    const f = await fixture();
    let recovered: ReturnType<typeof createSubscriptionService> | undefined;
    try {
      const source = fakeSource(); f.service.registerSource(source.registration);
      const subscription = await f.service.create("spc_one", { source: "fake", name: "Inbox" });
      f.deliver.mockRejectedValue(new Error("Space temporarily unavailable"));
      expect(await source.host.receive(event([subscription.id]))).toBe("stored");
      await f.service.flushPending();
      await f.service.dispose();
      f.deliver.mockReset();
      f.deliver.mockResolvedValue({ messageId: "recovered", delivered: [{ kind: "coordinator" }], at: "now" });
      recovered = createSubscriptionService(f.options);
      await recovered.open();
      await recovered.flushPending();
      expect(f.deliver).toHaveBeenCalledTimes(1);
      expect(f.deliver.mock.calls[0]![0]).toMatchObject({ kind: "external", event: { text: "hello", sender: { id: "sender" } } });
      await recovered.flushPending();
      expect(f.deliver).toHaveBeenCalledTimes(1);
    } finally { await recovered?.dispose(); await f.cleanup(); }
  });

  it("redelivers after a failed attempt in the same process and never redelivers a completed event", async () => {
    const f = await fixture();
    try {
      const source = fakeSource(); f.service.registerSource(source.registration);
      const subscription = await f.service.create("spc_one", { source: "fake", name: "Inbox" });
      f.deliver.mockRejectedValue(new Error("unavailable"));
      await source.host.receive(event([subscription.id]));
      await f.service.flushPending();
      f.deliver.mockClear();
      f.deliver.mockResolvedValue({ messageId: "ok", delivered: [], at: "now" });
      await f.service.flushPending();
      await f.service.flushPending();
      expect(f.deliver).toHaveBeenCalledTimes(1);
    } finally { await f.cleanup(); }
  });

  it("uses only explicit targets and fans out across Spaces sharing one channel", async () => {
    const f = await fixture();
    try {
      const source = fakeSource("chan", FEISHU_LIKE.schema, FEISHU_LIKE.extras); f.service.registerSource(source.registration);
      const channel = await f.service.saveChannel({ kind: "chan", config: { appId: "cli_shared" }, secret: "not-public", spaceId: "spc_one", routes: { roomTwo: "spc_two" } });
      const other = await f.service.saveChannel({ kind: "chan", config: { appId: "cli_other" }, secret: "not-public", spaceId: "spc_three" });
      const one = (await f.service.list("spc_one"))[0]!; const two = (await f.service.list("spc_two"))[0]!; const ignored = (await f.service.list("spc_three"))[0]!;
      expect(one.account).toBe(channel.id); expect(ignored.account).toBe(other.id);
      expect(source.start).toHaveBeenCalledTimes(1);
      expect(source.host.configuration().accounts).toHaveLength(2);
      expect(await source.host.receive(event([], { account: channel.id }))).toBe("filtered");
      expect(await source.host.receive(event([one.id, two.id, one.id], { account: channel.id }))).toBe("stored");
      await f.service.flushPending();
      expect(f.deliver).toHaveBeenCalledTimes(2);
      expect(f.deliver.mock.calls.map(([request]) => request.spaceId).sort()).toEqual(["spc_one", "spc_two"]);
      expect(await source.host.receive(event([ignored.id], { account: "wrong" }))).toBe("filtered");
    } finally { await f.cleanup(); }
  });

  it("filters disabled and archived targets, cancels the last active subscription and resumes on restore", async () => {
    const f = await fixture();
    try {
      const source = fakeSource(); f.service.registerSource(source.registration);
      const sub = await f.service.create("spc_one", { source: "fake", name: "Inbox" });
      const oldHost = source.host;
      await f.service.update("spc_one", sub.id, { enabled: false });
      expect(source.signals[0]!.aborted).toBe(true);
      expect(await oldHost.receive(event([sub.id]))).toBe("filtered");
      expect((await f.service.list("spc_one"))[0]!.status.state).toBe("disabled");
      await f.service.update("spc_one", sub.id, { enabled: true });
      const restoredHost = source.host;
      await f.service.setSpaceArchived("spc_one", true);
      expect(source.signals.at(-1)!.aborted).toBe(true);
      expect(await restoredHost.receive(event([sub.id]))).toBe("filtered");
      expect((await f.service.list("spc_one"))[0]!.status.state).toBe("stopped");
      await f.service.setSpaceArchived("spc_one", false);
      expect(await source.host.receive(event([sub.id]))).toBe("stored");
      await f.service.delete("spc_one", sub.id);
      expect(source.signals.at(-1)!.aborted).toBe(true);
    } finally { await f.cleanup(); }
  });

  it("honors authoritative archived Space state during restart", async () => {
    const f = await fixture(); let next: ReturnType<typeof createSubscriptionService> | undefined;
    try {
      const source = fakeSource(); f.service.registerSource(source.registration);
      await f.service.create("spc_one", { source: "fake", name: "Inbox" });
      await f.service.dispose();
      await writeFile(join(f.dataRoot, "spaces/spc_one/space.json"), JSON.stringify({ state: "archived" }));
      next = createSubscriptionService(f.options); const other = fakeSource(); next.registerSource(other.registration);
      await next.open();
      await next.list("spc_one");
      expect(other.start).not.toHaveBeenCalled();
    } finally { await next?.dispose(); await f.cleanup(); }
  });
});

describe("accounts, schemas and source state", () => {
  it("keeps secrets out of records, observer status, source failures and test results", async () => {
    const f = await fixture();
    try {
      const source = fakeSource("fake", { account: [{ key: "token", label: "Token", type: "secret", required: true }], filter: [] });
      f.service.registerSource(source.registration);
      const changes: SubscriptionChange[] = []; f.service.observe("spc_one", change => changes.push(change));
      const logs = vi.spyOn(console, "error").mockImplementation(() => {});
      const secret = "sensitive-never-return";
      const channel = await f.service.saveChannel({ kind: "fake", config: {}, secret, spaceId: "spc_one" });
      const sub = (await f.service.list("spc_one"))[0]!;
      source.host.report({ state: "error", reason: `Authentication rejected ${secret}` });
      source.test.mockResolvedValue({ ok: false, message: secret } as never);
      const testResult = await f.service.test("fake", { account: { id: channel.id, name: "Shared", config: {}, secret }, filter: {} });
      await f.service.test("fake", { account: { id: channel.id, name: "Shared", config: {} }, filter: {} });
      expect(source.test.mock.calls.at(-1)?.[0].account?.secret).toBe(secret);
      const publicData = JSON.stringify([channel, await f.service.listChannels(), await f.service.list("spc_one"), changes, testResult, logs.mock.calls]);
      expect(publicData).not.toContain(secret);
      expect(publicData).toContain("[redacted]");
      expect(channel.hasSecret).toBe(true);
      expect(sub.account).toBe(channel.id);
      expect(JSON.stringify(await f.secrets.readConfig("global"))).not.toContain(secret);
      logs.mockRestore();
    } finally { await f.cleanup(); }
  });

  it("requires a nonempty list and names the missing schema field", async () => {
    const f = await fixture();
    try {
      const source = fakeSource("fake", { account: [], filter: [{ key: "senders", label: "Senders", type: "list", required: true }] });
      f.service.registerSource(source.registration);
      await expect(f.service.create("spc_one", { source: "fake", name: "Mail", filter: { senders: [] } })).rejects.toThrow("senders");
      await expect(f.service.create("spc_one", { source: "fake", name: "Mail" })).rejects.toThrow("senders");
      expect(await f.service.create("spc_one", { source: "fake", name: "Mail", filter: { senders: ["owner@example.invalid"] } })).toMatchObject({ filter: { senders: ["owner@example.invalid"] } });
    } finally { await f.cleanup(); }
  });

  it("generates signing secrets on save, preserves omissions and regenerates empty generated secrets", async () => {
    const f = await fixture();
    try {
      const source = fakeSource("fake", { account: [], filter: [{ key: "signature", label: "Signature", type: "secret", required: true, generate: true }] });
      f.service.registerSource(source.registration);
      const sub = await f.service.create("spc_one", { source: "fake", name: "Webhook" });
      const id = subscriptionSecretId("subscription", sub.id);
      const first = f.secretValues.get(id);
      expect(first).toMatch(/^[0-9a-f]{64}$/);
      expect(sub.hasSecret).toBe(true);
      await f.service.update("spc_one", sub.id, { name: "Renamed" });
      expect(f.secretValues.get(id)).toBe(first);
      await f.service.update("spc_one", sub.id, { secret: "" });
      expect(f.secretValues.get(id)).toMatch(/^[0-9a-f]{64}$/);
      expect(f.secretValues.get(id)).not.toBe(first);
      const publicData = JSON.stringify(await f.service.list("spc_one"));
      expect(publicData).not.toContain(first);
      expect(source.host.configuration().subscriptions[0]!.secret).toBe(f.secretValues.get(id));
      await expect(f.service.update("spc_one", sub.id, { filter: { signature: "must-not-be-config" } })).rejects.toThrow("单独填");
    } finally { await f.cleanup(); }
  });

  it("returns a generated secret in plaintext once, in the result of the call that generated it, and nowhere else", async () => {
    const f = await fixture();
    try {
      const field = { key: "signature", label: "Signature", type: "secret" as const, required: true, generate: true };
      const hook = fakeSource("fake", { account: [], filter: [field] });
      f.service.registerSource(hook.registration);
      // A channel whose credential is generated: it is stored but never read back or written to a file in plaintext.
      const chan = fakeSource("chan", { account: [{ ...field, key: "secret", required: false }], filter: [] }, { channel: { nameFrom: "none" } });
      f.service.registerSource(chan.registration);
      const changes: SubscriptionChange[] = [];
      f.service.observe("spc_one", change => changes.push(change));
      const channel = await f.service.saveChannel({ kind: "chan", config: {}, spaceId: "spc_one" });
      const channelSecret = f.secretValues.get(subscriptionSecretId("account", channel.id))!;
      expect(channelSecret).toMatch(/^[0-9a-f]{64}$/);
      expect(channel.hasSecret).toBe(true);
      expect(channel).not.toHaveProperty("generatedSecret");
      const sub = await f.service.create("spc_one", { source: "fake", name: "Webhook" });
      const secret = sub.generatedSecret!;
      expect(secret).toBe(f.secretValues.get(subscriptionSecretId("subscription", sub.id)));
      // Reads give only hasSecret, never the plaintext.
      for (const read of [JSON.stringify(await f.service.list("spc_one")), JSON.stringify(await f.service.listChannels())]) {
        expect(read).not.toContain(secret);
        expect(read).not.toContain(channelSecret);
        expect(read).not.toContain("generatedSecret");
      }
      // Saving again without a new secret, or with one the user typed, returns no plaintext.
      expect((await f.service.update("spc_one", sub.id, { name: "Renamed" })).generatedSecret).toBeUndefined();
      expect((await f.service.update("spc_one", sub.id, { secret: "typed-by-user" })).generatedSecret).toBeUndefined();
      expect(await f.service.saveChannel({ id: channel.id, kind: "chan", config: {}, spaceId: "spc_one" })).not.toHaveProperty("generatedSecret");
      expect(f.secretValues.get(subscriptionSecretId("account", channel.id))).toBe(channelSecret);
      // Regenerating (empty string) is the only other way to see a new plaintext, again once.
      const again = await f.service.update("spc_one", sub.id, { secret: "" });
      expect(again.generatedSecret).toBe(f.secretValues.get(subscriptionSecretId("subscription", sub.id)));
      expect(again.generatedSecret).not.toBe(secret);
      // Approving a proposal creates the subscription, so it hands over the plaintext once too.
      const proposal = await f.service.propose("spc_one", { source: "fake", reason: "need a hook" });
      const approved = await f.service.decideProposal("spc_one", proposal.id, { decision: "approve", subscription: { source: "fake", name: "From proposal" } });
      expect(approved?.generatedSecret).toMatch(/^[0-9a-f]{64}$/);
      // Not in events, logs of the service, or any file it wrote.
      const plaintexts = [secret, again.generatedSecret!, channelSecret, approved!.generatedSecret!];
      const events = JSON.stringify(changes);
      for (const plain of plaintexts) expect(events).not.toContain(plain);
      const files: string[] = [];
      const walk = async (dir: string): Promise<void> => { for (const entry of await readdir(dir, { withFileTypes: true })) entry.isDirectory() ? await walk(join(dir, entry.name)) : files.push(await readFile(join(dir, entry.name), "utf8")); };
      await walk(f.dataRoot);
      const persisted = await f.secrets.readConfig("spc_one");
      expect(persisted).toMatchObject({ subscriptions: expect.arrayContaining([expect.objectContaining({ id: sub.id })]) });
      files.push(JSON.stringify(persisted), JSON.stringify(await f.secrets.readConfig("global")));
      for (const plain of plaintexts) expect(files.join("\n")).not.toContain(plain);
    } finally { await f.cleanup(); }
  });

  it("deletes a channel with its secret and managed subscriptions even while a Space still uses it", async () => {
    const f = await fixture();
    try {
      const source = fakeSource("chan", FEISHU_LIKE.schema, FEISHU_LIKE.extras); f.service.registerSource(source.registration);
      const channel = await f.service.saveChannel({ kind: "chan", config: { appId: "cli_a" }, secret: "secret", spaceId: "spc_one", routes: { room: "spc_two" } });
      expect(f.secretValues.get(subscriptionSecretId("account", channel.id))).toBe("secret");
      expect(await f.service.list("spc_one")).toHaveLength(1); expect(await f.service.list("spc_two")).toHaveLength(1);
      await f.service.deleteChannel(channel.id);
      expect(await f.service.listChannels()).toEqual([]);
      expect(await f.service.list("spc_one")).toEqual([]); expect(await f.service.list("spc_two")).toEqual([]);
      expect(f.secretValues.size).toBe(0);
      await expect(f.service.deleteChannel(channel.id)).rejects.toMatchObject({ code: "NOT_FOUND" });
    } finally { await f.cleanup(); }
  });

  it("notifies only the affected source on startup, cross-source edits and credential changes", async () => {
    const f = await fixture();
    try {
      const bot = fakeSource("bot", FEISHU_LIKE.schema, FEISHU_LIKE.extras);
      f.service.registerSource(bot.registration);
      const input = { kind: "bot", spaceId: "spc_one", config: { appId: "app" }, secret: "initial" };
      const channel = await f.service.saveChannel(input);
      const updated = vi.fn();
      bot.host.onConfigurationChange(updated);
      const schedule = fakeSource("scheduled");
      f.service.registerSource(schedule.registration);
      const other = await f.service.create("spc_one", { name: "Reminder", source: "scheduled" });
      await f.service.update("spc_one", other.id, { enabled: false });
      await f.service.saveChannel({ ...input, id: channel.id });
      expect(updated).not.toHaveBeenCalled();
      await f.service.saveChannel({ ...input, id: channel.id, secret: "updated" });
      expect(updated).toHaveBeenCalledTimes(1);
      expect(bot.host.configuration().accounts[0]?.secret).toBe("updated");
      await f.service.saveChannel({ ...input, id: channel.id, secret: "updated", routes: { desk: "spc_two" } });
      expect(updated).toHaveBeenCalledTimes(2);
      expect(bot.host.configuration().subscriptions).toHaveLength(2);
    } finally { await f.cleanup(); }
  });

  it("isolates source-state namespaces, persists cursors, and notifies configuration changes", async () => {
    const f = await fixture();
    try {
      const one = fakeSource("one"); const two = fakeSource("two");
      f.service.registerSource(one.registration); f.service.registerSource(two.registration);
      const first = await f.service.create("spc_one", { source: "one", name: "One" });
      await f.service.create("spc_one", { source: "two", name: "Two" });
      const changed = vi.fn(); one.host.onConfigurationChange(changed);
      await one.host.state.set("cursor", 42); await two.host.state.set("cursor", 7);
      expect(await one.host.state.get("cursor")).toBe(42);
      expect(await two.host.state.get("cursor")).toBe(7);
      await f.service.update("spc_one", first.id, { filter: { value: 1 } });
      expect(changed).toHaveBeenCalled();
      expect(one.host.configuration().subscriptions[0]!.filter).toEqual({ value: 1 });
      expect(Object.isFrozen(one.host.configuration().subscriptions)).toBe(true);
      await one.host.state.delete("cursor");
      expect(await one.host.state.get("cursor")).toBeUndefined();
      expect(await two.host.state.get("cursor")).toBe(7);
    } finally { await f.cleanup(); }
  });

  it("times out connection tests at 15 seconds", async () => {
    const f = await fixture();
    try {
      const source = fakeSource(); f.service.registerSource(source.registration);
      await f.service.listChannels();
      source.test.mockImplementation(() => new Promise(() => {}));
      vi.useFakeTimers();
      const pending = f.service.test("fake", { filter: {} });
      await vi.advanceTimersByTimeAsync(15_000);
      expect(await pending).toMatchObject({ ok: false, message: expect.stringContaining("15 seconds") });
    } finally { await f.cleanup(); }
  });
});

describe("proposals and recovery", () => {
  it("persists partial pending proposals and creates only on approval with complete form data", async () => {
    const f = await fixture();
    try {
      const source = fakeSource("fake", { account: [], filter: [{ key: "senders", label: "Senders", type: "list", required: true }] });
      f.service.registerSource(source.registration);
      const proposal = await f.service.propose("spc_one", { source: "fake", reason: "Follow reports" });
      expect(proposal.status).toBe("pending"); expect(await f.service.list("spc_one")).toEqual([]);
      await expect(f.service.decideProposal("spc_one", proposal.id, { decision: "approve", subscription: { source: "fake", name: "Mail" } })).rejects.toThrow("senders");
      expect((await f.service.listProposals("spc_one"))[0]!.status).toBe("pending");
      const result = await f.service.decideProposal("spc_one", proposal.id, { decision: "approve", subscription: { source: "fake", name: "Mail", filter: { senders: ["owner"] } } });
      expect(result).toMatchObject({ createdBy: "proposal" });
      expect((await f.service.listProposals("spc_one"))[0]!.status).toBe("approved");
      await expect(f.service.decideProposal("spc_one", proposal.id, { decision: "reject" })).rejects.toMatchObject({ code: "CONFLICT" });
      const rejected = await f.service.propose("spc_one", { source: "fake", reason: "Another" });
      expect(await f.service.decideProposal("spc_one", rejected.id, { decision: "reject" })).toBeNull();
      expect(await f.service.list("spc_one")).toHaveLength(1);
    } finally { await f.cleanup(); }
  });

  it("removes only the requested Space and its subscription secrets", async () => {
    const f = await fixture();
    try {
      const source = fakeSource(); f.service.registerSource(source.registration);
      const one = await f.service.create("spc_one", { source: "fake", name: "One", secret: "a" });
      await f.service.create("spc_two", { source: "fake", name: "Two", secret: "b" });
      await source.host.receive(event([one.id])); await f.service.flushPending();
      await f.service.forgetSpace("spc_one");
      await expect(readFile(join(f.dataRoot, "spaces/spc_one/events.jsonl"))).rejects.toMatchObject({ code: "ENOENT" });
      expect(f.secretValues.has(subscriptionSecretId("subscription", one.id))).toBe(false);
      expect(await f.service.list("spc_two")).toHaveLength(1);
    } finally { await f.cleanup(); }
  });

  it("does not lose completed dedup state when reopening", async () => {
    const f = await fixture(); let next: ReturnType<typeof createSubscriptionService> | undefined;
    try {
      const source = fakeSource(); f.service.registerSource(source.registration);
      const sub = await f.service.create("spc_one", { source: "fake", name: "One" });
      await source.host.receive(event([sub.id])); await f.service.flushPending();
      await f.service.dispose(); f.deliver.mockClear();
      next = createSubscriptionService(f.options); const restoredSource = fakeSource(); next.registerSource(restoredSource.registration);
      await next.open(); await next.listChannels();
      expect(await restoredSource.host.receive(event([sub.id]))).toBe("duplicate");
      await next.flushPending(); expect(f.deliver).not.toHaveBeenCalled();
    } finally { await next?.dispose(); await f.cleanup(); }
  });
});

describe("Space-level event deduplication", () => {
  it("delivers once with the first-created primary subscription and replies under its permission", async () => {
    const f = await fixture();
    try {
      const source = fakeSource(); f.service.registerSource(source.registration);
      const first = await f.service.create("spc_one", { source: "fake", name: "First", replyAllowed: false });
      const second = await f.service.create("spc_one", { source: "fake", name: "Second", replyAllowed: true });
      expect(await source.host.receive(event([second.id, first.id]))).toBe("stored");
      await f.service.flushPending();
      expect(f.deliver).toHaveBeenCalledTimes(1);
      expect(f.deliver.mock.calls[0][0]).toMatchObject({ kind: "external", subscriptionId: first.id, event: { subscriptionIds: [first.id, second.id] } });
      const rows = (await readFile(join(f.dataRoot, "spaces/spc_one/events.jsonl"), "utf8")).trim().split("\n").map(line => JSON.parse(line).record);
      expect(rows[0]).toMatchObject({ subscriptionId: first.id, subscriptionIds: [first.id, second.id] });
      expect(await source.host.receive(event([second.id]))).toBe("duplicate");
      await expect(f.service.replyExternal({ spaceId: "spc_one", eventId: "evt-1", text: "Answer" })).rejects.toMatchObject({ code: "REPLY_NOT_ALLOWED" });
      await f.service.update("spc_one", first.id, { replyAllowed: true });
      expect(await f.service.replyExternal({ spaceId: "spc_one", eventId: "evt-1", text: "Answer" })).toMatchObject({ state: "sent" });
      expect(source.send).toHaveBeenCalledTimes(1);
      expect(source.send.mock.calls[0][0].subscriptionId).toBe(first.id);
    } finally { await f.cleanup(); }
  });
});

describe("credential/configuration failure boundaries", () => {
  it("preserves the old credential and configuration on validation or atomic-write failure", async () => {
    const f = await fixture();
    try {
      const source = fakeSource("fake", { account: [], filter: [{ key: "senders", label: "Senders", type: "list", required: true }] });
      f.service.registerSource(source.registration);
      const sub = await f.service.create("spc_one", { source: "fake", name: "Inbox", secret: "original", filter: { senders: ["owner"] } });
      const key = subscriptionSecretId("subscription", sub.id);
      await expect(f.service.update("spc_one", sub.id, { secret: "replacement", filter: { senders: [] } })).rejects.toThrow("senders");
      expect(f.secretValues.get(key)).toBe("original");
      vi.spyOn(f.secrets, "writeConfig").mockRejectedValueOnce(new Error("disk full"));
      await expect(f.service.update("spc_one", sub.id, { secret: "replacement", name: "New name" })).rejects.toThrow();
      expect(f.secretValues.get(key)).toBe("original");
      expect((await f.service.list("spc_one"))[0].name).toBe("Inbox");
    } finally { await f.cleanup(); }
  });
});
