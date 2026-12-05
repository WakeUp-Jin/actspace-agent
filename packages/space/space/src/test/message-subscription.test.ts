import { readFile, writeFile } from "node:fs/promises";
import { appendRowChecksum } from "@actspace/append-store";
import { homePath } from "@actspace/shared";
import { describe, expect, it } from "vitest";
import { fixture } from "./helpers.js";

describe("message subscription identity", () => {
  it("persists the primary subscription for same-source events and replies across restart", async () => {
    const f = await fixture();
    const spaceId = f.detail.space.id;
    for (const subscriptionId of ["sub-a", "sub-b"]) {
      await f.service.deliver({
        kind: "external", spaceId, source: "schedule", subscriptionId, subscriptionName: subscriptionId, text: "tick",
        event: { id: `evt-${subscriptionId}`, at: new Date().toISOString(), text: "tick", conversation: "timer", addressed: false, sender: { id: "timer", human: false }, subscriptionIds: ["sub-b", "sub-a"] },
      });
    }
    await f.service.deliver({ kind: "reply", spaceId, source: "schedule", subscriptionId: "sub-a", eventId: "evt-sub-a", text: "reply" });
    const expected = [
      { kind: "external", eventId: "evt-sub-a", subscriptionId: "sub-a" },
      { kind: "external", eventId: "evt-sub-b", subscriptionId: "sub-b" },
      { kind: "reply", eventId: "evt-sub-a", subscriptionId: "sub-a" },
    ];
    expect((await f.service.messages(spaceId)).entries).toMatchObject(expected);
    const next = await f.reopen();
    expect((await next.messages(spaceId)).entries).toMatchObject(expected);
  });

  it("opens old persisted index rows without a subscription id", async () => {
    const f = await fixture();
    const spaceId = f.detail.space.id;
    await f.service.deliver({ kind: "reply", spaceId, source: "mail", subscriptionId: "sub-old", eventId: "evt-old", text: "legacy" });
    await f.service.dispose();
    const path = homePath(f.root, "spaces", spaceId, "messages.jsonl");
    const old = JSON.parse((await readFile(path, "utf8")).trim());
    delete old.record.subscriptionId;
    old.checksum = appendRowChecksum(old.seq, old.record);
    await writeFile(path, `${JSON.stringify(old)}\n`);
    const next = await f.reopen();
    expect((await next.messages(spaceId)).entries).toMatchObject([{ preview: "legacy", eventId: "evt-old" }]);
    expect((await next.messages(spaceId)).entries[0]).not.toHaveProperty("subscriptionId");
  });
});
