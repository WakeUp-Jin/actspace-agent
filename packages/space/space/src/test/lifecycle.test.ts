import { describe, expect, it } from "vitest";
import { ROSTER_SERVICE } from "@actspace/roster";
import { SPACE_BOARD_SERVICE } from "@actspace/space-board";
import { apply, inject } from "../plugin.js";
import { manifest } from "../manifest.js";
import { SPACE_SERVICE } from "../service-keys.js";
import { createSpaceSkeleton } from "../service.js";

function fakeContext(services: Record<string, unknown> = {}) {
  const provided = new Map<string, unknown>();
  const ctx = { get: (id: string) => provided.get(id) ?? services[id], provide: (id: string, value: unknown) => { provided.set(id, value); } };
  return { ctx: ctx as never, provided };
}

describe("space", () => {
  it("keeps the plugin inject list and the manifest in step and provides its service", () => {
    expect([...inject]).toEqual([...(manifest.behaviors[0]?.injects ?? [])]);
    expect(manifest.behaviors[0]?.provides).toEqual([SPACE_SERVICE.id]);
  });

  it("fails at load time when a service it depends on is missing", () => {
    expect(() => apply(fakeContext().ctx)).toThrow("requires space.roster");
  });

  it("two copies installed side by side do not share state", () => {
    const needed = { [ROSTER_SERVICE.id]: {}, [SPACE_BOARD_SERVICE.id]: {} };
    const first = fakeContext(needed);
    const second = fakeContext(needed);
    apply(first.ctx);
    apply(second.ctx);
    const one = first.provided.get(SPACE_SERVICE.id);
    const two = second.provided.get(SPACE_SERVICE.id);
    expect(one).toBeDefined();
    expect(one).not.toBe(two);
  });

  it("answers an unimplemented method with a clear error", async () => {
    const service = createSpaceSkeleton() as unknown as Record<string, (...args: unknown[]) => unknown>;
    const names = Object.keys(service).filter(name => name !== "observe" && name !== "sessionContext" && name !== "sources");
    expect(names.length).toBeGreaterThan(0);
    for (const name of names) {
      let failure: unknown;
      try { await service[name]!(); } catch (error) { failure = error; }
      expect(failure, name).toMatchObject({ code: "NOT_IMPLEMENTED" });
    }
  });
});
