import { readFile, rm, stat, writeFile } from "node:fs/promises";
import { homePath } from "@actspace/shared";
import type { SpaceChange } from "@actspace/shared";
import { describe, expect, it, vi } from "vitest";
import { SPACE_INSTRUCTIONS_LIMIT_BYTES, spaceInstructionsPath } from "../storage.js";
import { begin, finish, fixture } from "./helpers.js";

type Fixture = Awaited<ReturnType<typeof fixture>>;
const recordPath = (f: Fixture, id: string) => homePath(f.root, "spaces", id, "space.json");
const recordOf = async (f: Fixture, id: string) => JSON.parse(await readFile(recordPath(f, id), "utf8")) as Record<string, unknown>;
const fileOf = (f: Fixture, id: string) => readFile(spaceInstructionsPath(f.root, id), "utf8");

describe("Space instructions file", () => {
  it("keeps the text in <Space dir>/AGENTS.md, not in space.json", async () => {
    const f = await fixture(),
      id = f.detail.space.id;
    expect(spaceInstructionsPath(f.root, id)).toBe(homePath(f.root, "spaces", id, "AGENTS.md"));
    expect(await fileOf(f, id)).toBe("Build carefully");
    // Older builds refuse a record without the string, so the field stays, empty.
    expect((await recordOf(f, id)).instructions).toBe("");
    expect(f.detail.space.instructions).toBe("Build carefully");
    const metadata = await stat(spaceInstructionsPath(f.root, id));
    if (process.platform !== "win32") expect(metadata.mode & 0o777).toBe(0o600);
  });

  it("rewrites the file on every edit and hands the new text to each session of the Space", async () => {
    const f = await fixture(),
      space = f.detail.space;
    const before = f.service.sessionContext(space.members[0].sessionId)!;
    await f.service.update(space.id, { instructions: "# Rules\n\n- Reply in English\n" });
    expect(await fileOf(f, space.id)).toBe("# Rules\n\n- Reply in English\n");
    expect((await recordOf(f, space.id)).instructions).toBe("");
    for (const sessionId of [space.coordinator.sessionId, space.members[0].sessionId])
      expect(f.service.sessionContext(sessionId)).toMatchObject({ instructions: "# Rules\n\n- Reply in English\n" });
    expect(f.service.sessionContext(space.members[0].sessionId)!.version).toBeGreaterThan(before.version);
    // A rename does not touch the file.
    const written = (await stat(spaceInstructionsPath(f.root, space.id))).mtimeMs;
    await f.service.update(space.id, { name: "Renamed" });
    expect((await stat(spaceInstructionsPath(f.root, space.id))).mtimeMs).toBe(written);
  });

  it("reads the file back after a restart, including text edited on disk while stopped", async () => {
    const f = await fixture(),
      id = f.detail.space.id;
    await f.service.update(id, { instructions: "Saved" });
    expect((await (await f.reopen()).get(id))?.space.instructions).toBe("Saved");
    await writeFile(spaceInstructionsPath(f.root, id), "Edited by hand");
    const next = await f.reopen();
    expect((await next.get(id))?.space.instructions).toBe("Edited by hand");
    expect(next.sessionContext(f.detail.space.coordinator.sessionId)?.instructions).toBe("Edited by hand");
  });

  it("keeps cleared instructions cleared: an empty file, not the old space.json text", async () => {
    const f = await fixture(),
      id = f.detail.space.id;
    await f.service.update(id, { instructions: "" });
    expect(await fileOf(f, id)).toBe("");
    expect((await (await f.reopen()).get(id))?.space.instructions).toBe("");
  });

  it("moves text a build before AGENTS.md left in space.json into the file once", async () => {
    const f = await fixture(),
      id = f.detail.space.id;
    await rm(spaceInstructionsPath(f.root, id));
    await writeFile(recordPath(f, id), `${JSON.stringify({ ...(await recordOf(f, id)), instructions: "Old note" }, null, 2)}\n`);
    const next = await f.reopen();
    expect((await next.get(id))?.space.instructions).toBe("Old note");
    expect(await fileOf(f, id)).toBe("Old note");
    // The old copy is emptied with the move: deleting the file later must not bring the text back.
    expect((await recordOf(f, id)).instructions).toBe("");
    await next.update(id, { name: "Saved again" });
    expect((await recordOf(f, id)).instructions).toBe("");
    expect((await (await f.reopen()).get(id))?.space.instructions).toBe("Old note");
  });

  it("creates no file for a Space without instructions", async () => {
    const f = await fixture();
    const { space } = await f.service.create({ name: "Plain" });
    expect(space.instructions).toBe("");
    await expect(fileOf(f, space.id)).rejects.toMatchObject({ code: "ENOENT" });
    expect((await (await f.reopen()).get(space.id))?.space.instructions).toBe("");
  });

  it("refuses more than 64 KB on create and on update, and leaves the saved text alone", async () => {
    const f = await fixture(),
      id = f.detail.space.id;
    const tooLong = "规".repeat(Math.floor(SPACE_INSTRUCTIONS_LIMIT_BYTES / 3) + 1);
    await expect(f.service.update(id, { instructions: tooLong })).rejects.toMatchObject({ code: "INVALID_ARGUMENT" });
    await expect(f.service.create({ name: "Long", instructions: tooLong })).rejects.toMatchObject({ code: "INVALID_ARGUMENT" });
    expect(await fileOf(f, id)).toBe("Build carefully");
    expect((await f.service.get(id))?.space.instructions).toBe("Build carefully");
    await f.service.update(id, { instructions: "a".repeat(SPACE_INSTRUCTIONS_LIMIT_BYTES) });
    expect((await fileOf(f, id)).length).toBe(SPACE_INSTRUCTIONS_LIMIT_BYTES);
  });

  it("gives each session the path of the file, which holds only the Space id", async () => {
    const f = await fixture(),
      space = f.detail.space;
    for (const sessionId of [space.coordinator.sessionId, space.members[0].sessionId])
      expect(f.service.sessionContext(sessionId)?.instructionsPath).toBe(spaceInstructionsPath(f.root, space.id));
  });
});

describe("Space instructions edited in the file while the service runs", () => {
  const changes = (f: Fixture, id: string) => {
    const seen: SpaceChange[] = [];
    f.service.observe(id, (change) => { if (change.type === "space-changed") seen.push(change); });
    return seen;
  };
  const inMemory = (f: Fixture) => f.service.sessionContext(f.detail.space.coordinator.sessionId)!;

  it("reads the file again on sync: every session gets the new text, and the UI is told once", async () => {
    const f = await fixture(),
      space = f.detail.space,
      seen = changes(f, space.id),
      before = inMemory(f).version;
    await writeFile(spaceInstructionsPath(f.root, space.id), "- Reply in English\n");
    // Nothing watches the file: memory changes when a Turn (or the UI) asks.
    expect(inMemory(f).instructions).toBe("Build carefully");
    await f.service.syncInstructions(space.id);
    for (const sessionId of [space.coordinator.sessionId, space.members[0].sessionId])
      expect(f.service.sessionContext(sessionId)?.instructions).toBe("- Reply in English\n");
    expect(inMemory(f).version).toBeGreaterThan(before);
    expect(seen.map((change) => change.type === "space-changed" && change.space.instructions)).toEqual(["- Reply in English\n"]);
    // space.json is not where the text lives, and a sync writes nothing.
    expect((await recordOf(f, space.id)).instructions).toBe("");
  });

  it("changes nothing when the file is the same: no new version, no event", async () => {
    const f = await fixture(),
      space = f.detail.space,
      seen = changes(f, space.id),
      before = inMemory(f);
    await Promise.all([f.service.syncInstructions(space.id), f.service.syncInstructions(space.id)]);
    await f.service.syncInstructions(space.id);
    expect(inMemory(f)).toBe(before);
    expect(seen).toEqual([]);
    await expect(f.service.syncInstructions("spc_missing")).resolves.toBeUndefined();
  });

  it("treats a deleted file as no instructions, also after a restart", async () => {
    const f = await fixture(),
      id = f.detail.space.id;
    await rm(spaceInstructionsPath(f.root, id));
    await f.service.syncInstructions(id);
    expect(inMemory(f).instructions).toBe("");
    expect((await (await f.reopen()).get(id))?.space.instructions).toBe("");
  });

  it("shows the file as it is when the Space is opened", async () => {
    const f = await fixture(),
      id = f.detail.space.id;
    await writeFile(spaceInstructionsPath(f.root, id), "Edited by hand");
    expect((await f.service.get(id))?.space.instructions).toBe("Edited by hand");
  });

  it("picks up what a Turn wrote when that Turn stops", async () => {
    const f = await fixture(),
      space = f.detail.space,
      id = space.coordinator.sessionId,
      session = f.handles.get(id)!.session;
    const run = await begin(session, false);
    await f.service.sessionChanged(id);
    await writeFile(spaceInstructionsPath(f.root, space.id), "Written by the coordinator");
    await f.service.sessionChanged(id);
    // Still working: the file is read when the Turn ends, not on every session event.
    expect(inMemory(f).instructions).toBe("Build carefully");
    await finish(session, run, "completed");
    await f.service.sessionChanged(id);
    await vi.waitFor(() => expect(inMemory(f).instructions).toBe("Written by the coordinator"));
  });

  it("keeps the text of the file when something else about the Space is saved", async () => {
    const f = await fixture(),
      id = f.detail.space.id;
    await writeFile(spaceInstructionsPath(f.root, id), "From the file");
    await f.service.syncInstructions(id);
    expect((await f.service.update(id, { name: "Renamed" })).instructions).toBe("From the file");
    expect(await fileOf(f, id)).toBe("From the file");
    expect(inMemory(f)).toMatchObject({ spaceName: "Renamed", instructions: "From the file" });
  });

  it("refuses a save made over a file that changed since, loads the new text, and lets the next save replace it", async () => {
    const f = await fixture(),
      id = f.detail.space.id,
      seen = changes(f, id);
    await writeFile(spaceInstructionsPath(f.root, id), "Written by the coordinator");
    await expect(f.service.update(id, { instructions: "Typed in the panel" })).rejects.toMatchObject({ code: "CONFLICT" });
    expect(await fileOf(f, id)).toBe("Written by the coordinator");
    expect(inMemory(f).instructions).toBe("Written by the coordinator");
    expect(seen).toHaveLength(1);
    expect((await f.service.update(id, { instructions: "Typed in the panel" })).instructions).toBe("Typed in the panel");
    expect(await fileOf(f, id)).toBe("Typed in the panel");
  });

  it("never lets a read that began before a save put the older text back", async () => {
    const f = await fixture(),
      id = f.detail.space.id;
    const reading = f.service.syncInstructions(id);
    await f.service.update(id, { instructions: "Saved" });
    await reading;
    expect(inMemory(f).instructions).toBe("Saved");
    await f.service.syncInstructions(id);
    expect(inMemory(f).instructions).toBe("Saved");
  });

  it("uses only the whole lines that fit in 64 KB of a longer file, marks it, and refuses to save over it", async () => {
    const f = await fixture(),
      id = f.detail.space.id;
    const line = `- ${"规".repeat(100)}\n`,
      lines = Math.floor(SPACE_INSTRUCTIONS_LIMIT_BYTES / Buffer.byteLength(line)) + 5;
    await writeFile(spaceInstructionsPath(f.root, id), line.repeat(lines));
    await f.service.syncInstructions(id);
    const space = (await f.service.get(id))!.space;
    expect(space.instructionsOversize).toBe(true);
    expect(Buffer.byteLength(space.instructions)).toBeLessThanOrEqual(SPACE_INSTRUCTIONS_LIMIT_BYTES);
    expect(space.instructions).toBe(line.repeat(Math.floor(SPACE_INSTRUCTIONS_LIMIT_BYTES / Buffer.byteLength(line))));
    // Saving the part that was read would drop the rest of the file.
    await expect(f.service.update(id, { instructions: "Short" })).rejects.toMatchObject({ code: "INVALID_ARGUMENT" });
    expect((await fileOf(f, id)).length).toBe(line.length * lines);
    // The mark is read from the file each time: it is not stored, and it goes when the file is short again.
    await f.service.update(id, { name: "Renamed" });
    expect(await recordOf(f, id)).not.toHaveProperty("instructionsOversize");
    expect((await (await f.reopen()).get(id))?.space.instructionsOversize).toBe(true);
    await writeFile(spaceInstructionsPath(f.root, id), "Short again");
    const next = await f.reopen();
    expect((await next.get(id))?.space).toMatchObject({ instructions: "Short again" });
    expect((await next.get(id))?.space.instructionsOversize).toBeUndefined();
  });

  it("cuts one over-long line at a whole character", async () => {
    const f = await fixture(),
      id = f.detail.space.id;
    // 1 byte, then 3-byte characters: the limit falls inside a character.
    await writeFile(spaceInstructionsPath(f.root, id), `a${"规".repeat(SPACE_INSTRUCTIONS_LIMIT_BYTES / 3 + 10)}`);
    await f.service.syncInstructions(id);
    const text = inMemory(f).instructions;
    expect(text.endsWith("规")).toBe(true);
    expect(text).not.toContain("\uFFFD");
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(SPACE_INSTRUCTIONS_LIMIT_BYTES);
  });
});
