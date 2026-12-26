import { readFile, rm, stat, writeFile } from "node:fs/promises";
import { homePath } from "@actspace/shared";
import { describe, expect, it } from "vitest";
import { SPACE_INSTRUCTIONS_LIMIT_BYTES, spaceInstructionsPath } from "../storage.js";
import { fixture } from "./helpers.js";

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
});
