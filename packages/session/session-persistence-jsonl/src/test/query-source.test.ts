import { appendFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { createCoreCodecRegistry, createSessionHeader } from "@actspace/session-journal";
import type { JsonlSessionStorage } from "../storage.js";

// The descriptor is read in a worker thread, which loads the built file.
const registry = createCoreCodecRegistry();
let dataRoot: string;
let storage: JsonlSessionStorage;
beforeAll(async () => {
  dataRoot = await mkdtemp(join(tmpdir(), "jsonl-query-source-"));
  const { JsonlSessionStorage: BuiltStorage } = await import(new URL("../../dist/storage.js", import.meta.url).href);
  storage = new BuiltStorage({ dataRoot, runtimeId: "test", registry });
});
afterAll(async () => { await storage.close(); await rm(dataRoot, { recursive: true, force: true }); });

let created = 0;
/** A Journal whose event lines have the given byte lengths, followed by `torn` bytes that end in no newline. */
async function journalWith(lines: readonly number[], torn = 0): Promise<string> {
  const id = `source-${created++}`;
  await (await storage.create(createSessionHeader({ sessionId: id, createdAt: "2026-12-21T00:00:00.000Z", lineage: null, createdWith: { profileId: "test", runtimeContractVersion: "1", manifestDigest: "test", plugins: [], codecSetDigest: registry.digest } }))).close();
  const row = (seq: number, bytes: number) => {
    const empty = JSON.stringify({ recordKind: "event", seq, type: "session/title-set", eventVersion: 1, criticality: "required", time: "2026-12-21T00:00:00.000Z", source: { ownerPluginId: "@actspace/core" }, data: { title: "" }, surface: null, provenance: { sourceEventSeqs: [], contributorIds: [], runtimeSelectionSeq: null } });
    return `${empty.replace('"title":""', `"title":"${"x".repeat(bytes - empty.length)}"`)}\n`;
  };
  await appendFile(storage.journalPath(id), lines.map((bytes, seq) => row(seq, bytes)).join("") + "y".repeat(torn));
  return id;
}

const KIB = 1024;
const SHORT = 400;
it.each([
  ["no event", [], 0, -1],
  ["one short event", [SHORT], 0, 0],
  ["short events", [SHORT, SHORT, SHORT], 0, 2],
  // The last line is found by reading backwards in growing steps; each of these ends in a different step.
  ["a last event just under the first step", [SHORT, 4 * KIB - 10], 0, 1],
  ["a last event just over the first step", [SHORT, 4 * KIB + 10], 0, 1],
  ["a 20 KiB last event", [SHORT, 20 * KIB], 0, 1],
  ["a 100 KiB last event", [SHORT, 100 * KIB], 0, 1],
  ["a 400 KiB last event", [SHORT, 400 * KIB], 0, 1],
  ["a last event of the largest size allowed", [SHORT, KIB * KIB], 0, 1],
  ["a single event larger than every early step", [300 * KIB], 0, 0],
  ["a short torn tail", [SHORT, SHORT], 100, 1],
  ["a torn tail longer than the first step", [SHORT, SHORT], 10 * KIB, 1],
  ["a torn tail of most of a megabyte behind a long event", [SHORT, 50 * KIB], 900 * KIB, 1],
  ["only a torn tail", [], 100, -1],
  ["only a long torn tail", [], 500 * KIB, -1],
])("reports the last complete event of a Journal with %s", async (_name, lines, torn, throughSeq) => {
  expect((await storage.querySource(await journalWith(lines, torn))).throughSeq).toBe(throughSeq);
});

it.each([
  ["a last event over 1 MiB", [SHORT, KIB * KIB + 2], 0, "Invalid or oversized Journal tail."],
  ["an unfinished line over 1 MiB and nothing complete in reach", [], 3 * KIB * KIB, "Journal incomplete tail exceeds 1 MiB."],
])("refuses a Journal with %s", async (_name, lines, torn, message) => {
  await expect(storage.querySource(await journalWith(lines, torn))).rejects.toThrow(message);
});
