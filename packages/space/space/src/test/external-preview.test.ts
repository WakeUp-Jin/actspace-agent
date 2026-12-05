import { readFile, writeFile } from "node:fs/promises";
import { appendRowChecksum } from "@actspace/append-store";
import { homePath, SPACE_MESSAGE_PREVIEW_CHARS } from "@actspace/shared";
import { describe, expect, it } from "vitest";
import { fixture } from "./helpers.js";

const wrapped = '<external_event source="webhook">\nwarning\nwrapped body\n</external_event>';

describe("external event previews", () => {
  it.each(["部署完成 <main> & ready", "🙂".repeat(90), "", " \n\t", '<external_event source="literal">', wrapped])
    ("indexes raw event text %j while delivering the wrapped model text", async (text) => {
      const f = await fixture();
      const spaceId = f.detail.space.id;
      await f.service.deliver({
        kind: "external", spaceId, source: "webhook", subscriptionId: "sub-1", subscriptionName: "部署",
        text: wrapped,
        event: { id: "evt-1", at: new Date().toISOString(), text, sender: { id: "webhook", human: false }, subscriptionIds: ["sub-1"], conversation: "deploy", addressed: false },
      });
      const expected = [...text].slice(0, SPACE_MESSAGE_PREVIEW_CHARS).join("");
      expect((await f.service.messages(spaceId)).entries[0]?.preview).toBe(expected);
      expect(JSON.stringify(f.handles.get(f.detail.space.coordinator.sessionId)!.events)).toContain("wrapped body");
      const next = await f.reopen();
      expect((await next.messages(spaceId)).entries[0]?.preview).toBe(expected);
    });

  it("replaces an early wrapped header without rewriting the log", async () => {
    const preview = [...'<external_event source="webhook" subscription="部署通知" from="webhook" event="evt-early-record" at="2026-12-04T00:00:00Z">'].slice(0, SPACE_MESSAGE_PREVIEW_CHARS).join("");
    const f = await fixture();
    const spaceId = f.detail.space.id;
    await f.service.deliver({ kind: "reply", spaceId, source: "webhook", subscriptionId: "sub-1", eventId: "evt-1", text: "seed" });
    await f.service.dispose();
    const path = homePath(f.root, "spaces", spaceId, "messages.jsonl");
    const row = JSON.parse((await readFile(path, "utf8")).trim());
    row.record = { ...row.record, kind: "external", from: { kind: "external", source: "webhook" }, preview };
    row.checksum = appendRowChecksum(row.seq, row.record);
    const stored = `${JSON.stringify(row)}\n`;
    await writeFile(path, stored);
    const next = await f.reopen();
    expect((await next.messages(spaceId)).entries[0]?.preview).toBe("（早期记录，没有保存内容预览）");
    expect(await readFile(path, "utf8")).toBe(stored);
    expect(f.errors).toEqual([]);
  });
});
