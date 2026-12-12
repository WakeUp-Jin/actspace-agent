import { it, expect } from "vitest";
import { createBoardService } from "@actspace/space-board";
import { registerSpace } from "../host.js";
import { fixture } from "./helpers.js";

it("reads through the production Space registration and rejects foreign fields before opening storage", async () => {
  const f = await fixture();
  const board = createBoardService({ dataRoot: f.root });
  const entries = new Map();
  const off = registerSpace({
    add(name, _version, run) {
      expect(entries.has(name)).toBe(false);
      entries.set(name, run);
      return () => { entries.delete(name); };
    }, publish() {},
  }, f.service, board, async () => { throw new Error("Unexpected stats query"); });
  try {
    const read = entries.get("spaces.board");
    const spaceId = f.detail.space.id;
    await expect(read({ spaceId, other: "x" })).rejects.toThrow("Invalid parameters");
    expect(await read({ spaceId })).toEqual({ ok: true, value: await board.read(spaceId) });
  } finally { off(); await board.dispose(); }
  expect(entries.size).toBe(0);
});
