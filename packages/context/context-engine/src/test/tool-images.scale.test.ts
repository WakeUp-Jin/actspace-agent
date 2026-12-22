import { expect, it } from "vitest";
import { createCoreCodecRegistry, SessionJournal } from "@actspace/session-journal";
import { countingHistory, syntheticSessionEvents } from "@actspace/session-journal/testing";
import { begin, capture, frame, image, name, next, pluginId, request, result } from "./tool-images-fixture.js";

async function exercise(count: number) {
  // Store a real, compacted image history before the memory window. No unbounded work after open.
  const seed = syntheticSessionEvents(count).map(event => {
    if (event.type !== "tool/call" && event.type !== "tool/result") return event;
    const data = event.data as { callId: string };
    const block = frame(100 + event.seq);
    return { ...event, data: { ...data, name, pluginId, ...(event.type === "tool/result"
      ? { modelOutput: [block], artifacts: [block.artifact] } : {}) } };
  });
  const history = countingHistory(seed);
  const journal = new SessionJournal({ registry: createCoreCodecRegistry(), seed, history, retainedEvents: 10 });
  journal.releaseDurable(journal.lastSeq);
  history.reset();
  const first = seed.find(event => event.type === "tool/result")!;
  const archived = 100 + first.seq;
  begin(journal);
  capture(journal);
  const stream = journal.toolImages.stream("s", pluginId, name)!;
  const page = stream.page(20)!;
  expect(stream.page(20, page.nextCursor)?.records).toHaveLength(20);
  expect(stream.get("F" + archived)?.artifact).toEqual(frame(archived).artifact);
  let reads = 0;
  let bytes = 0;
  const read = (id: string) => {
    reads++;
    bytes += image(Number(id.split("-")[1])).byteLength;
    return "image/png";
  };
  const ordinary = await request(journal, "initial", { read });
  expect(ordinary.images).toEqual(["image-4", "image-5", "image-6"]);
  result(journal, "recall", frame(archived, "recall"));
  next(journal, "initial", "next");
  const recalled = await request(journal, "next", { read });
  expect(recalled.images).toEqual(["image-5", "image-6", "image-" + archived]);
  const metrics = { eventsRead: history.eventsRead, historyCalls: history.calls, pageSize: page.records.length,
    ordinaryImages: ordinary.images.length, recalledImages: recalled.images.length, reads, bytes };
  console.info("Image history", { events: seed.length, ...metrics });
  return metrics;
}

it("bounds image lookups and archive reads across 1k and 10k histories", async () => {
  const small = await exercise(1_000);
  const large = await exercise(10_000);
  expect(small).toEqual({ eventsRead: 0, historyCalls: 0, pageSize: 20, ordinaryImages: 3, recalledImages: 3, reads: 6, bytes: 402 });
  expect(large).toEqual(small);
});
