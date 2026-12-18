import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { appendRowChecksum } from "@actspace/append-store";
import type { EventRow } from "../events.js";
import { createSubscriptionService } from "../service.js";
import { event, fakeSource, FEISHU_LIKE, fixture } from "./helpers.js";

vi.mock("node:fs/promises", async importOriginal => {
  const fs = await importOriginal<typeof import("node:fs/promises")>();
  return { ...fs, readFile: vi.fn(fs.readFile) };
});

async function measure(historySize: number) {
  const f = await fixture(); let service: ReturnType<typeof createSubscriptionService> | undefined;
  try {
    const source = fakeSource(); f.service.registerSource(source.registration);
    const subscription = await f.service.create("spc_one", { source: "fake", name: "Inbox", replyAllowed: true });
    const channelSource = () => fakeSource("chat", FEISHU_LIKE.schema, FEISHU_LIKE.extras);
    f.service.registerSource(channelSource().registration);
    const channel = await f.service.saveChannel({ kind: "chat", config: { appId: "unit" }, secret: "local", spaceId: "spc_one", routes: { desk: "spc_two" } });
    const managed = (await f.service.list("spc_one")).find(row => row.managedBy === channel.id)!;
    const [other] = await f.service.list("spc_two");
    await f.service.dispose();
    const lines: string[] = [];
    for (let i = 0; i < historySize; i++) {
      const target = i % 2 === 0 ? managed : subscription;
      const payload = event([target.id], { id: `historical-${i}`, ...(target.account ? { account: target.account } : {}) });
      const stored: EventRow = { schemaVersion: 1, eventId: payload.id, subscriptionId: target.id, subscriptionIds: [target.id], at: payload.at, sender: payload.sender, conversation: payload.conversation, stage: "stored", event: payload };
      const { event: _event, ...base } = stored;
      const delivered: EventRow = { ...base, stage: "delivered" };
      for (const record of [stored, delivered]) {
        const seq = lines.length + 1;
        lines.push(JSON.stringify({ seq, record, checksum: appendRowChecksum(seq, record) }));
      }
    }
    await writeFile(join(f.dataRoot, "spaces/spc_one/events.jsonl"), lines.join("\n") + "\n");
    service = createSubscriptionService(f.options);
    const live = fakeSource(); service.registerSource(live.registration);
    const chat = channelSource(); service.registerSource(chat.registration);
    await service.open(); await service.listChannels(); await service.flushPending();
    vi.mocked(readFile).mockClear();
    for (const i of [0, historySize - 2]) {
      expect(await chat.host.receive(event([other!.id], { id: `historical-${i}`, account: channel.id }))).toBe("duplicate");
    }
    expect(await live.host.receive(event([subscription.id]))).toBe("stored");
    await service.flushPending();
    expect(await live.host.receive(event([subscription.id]))).toBe("duplicate");
    expect(await service.replyExternal({ spaceId: "spc_one", eventId: "evt-1", text: "Answer" })).toMatchObject({ state: "sent" });
    const readCalls = vi.mocked(readFile).mock.calls.length;
    const eventJournalReads = vi.mocked(readFile).mock.calls.filter(([path]) => String(path).endsWith("events.jsonl")).length;
    return { readCalls, eventJournalReads, deliveries: f.deliver.mock.calls.length, sends: live.send.mock.calls.length };
  } finally { await service?.dispose(); await f.cleanup(); }
}

describe("subscription ingestion/reply event volume", () => {
  it("event-volume test: does zero history reads after startup with 1k and 10k historical events", async () => {
    const small = await measure(1_000);
    const large = await measure(10_000);
    expect(small).toEqual({ readCalls: 0, eventJournalReads: 0, deliveries: 2, sends: 1 });
    expect(large).toEqual(small);
  });
});
