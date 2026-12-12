import { it, expect, vi } from "vitest";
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

it("subscribes before reading Space detail and cannot resurrect a stopped observation", async () => {
  const f = await fixture();
  const board = createBoardService({ dataRoot: f.root });
  const publish = vi.fn(), entries = new Map();
  const off = registerSpace({
    add(name, _version, run) { entries.set(name, run); return () => { entries.delete(name); }; },
    publish,
  }, f.service, board, async () => { throw new Error("Unexpected stats query"); });
  const spaceId = f.detail.space.id, caller = { connectionId: "desktop", onClose: vi.fn() };
  const get = f.service.get.bind(f.service);
  vi.spyOn(f.service, "get").mockImplementationOnce(async id => {
    const detail = await get(id);
    await f.service.update(id, { name: "同步中" });
    await entries.get("spaces.unobserve")({ spaceId }, caller);
    return detail;
  });
  try {
    const result = await entries.get("spaces.observe")({ spaceId }, caller);
    expect(result.value.space.name).toBe(f.detail.space.name);
    expect(publish).toHaveBeenCalledWith(expect.objectContaining({
      kind: "spaceChanged", payload: expect.objectContaining({ change: expect.objectContaining({ type: "space-changed" }) }),
    }), "desktop");
    publish.mockClear();
    await f.service.update(spaceId, { name: "已退订" });
    expect(publish).not.toHaveBeenCalled();
  } finally { off(); await board.dispose(); }
});
