import { describe, expect, it } from "vitest";
import { createCordisRoot } from "@actspace/cordis-adapter";
import { createBoardSkeleton } from "@actspace/space-board";
import { apply, inject } from "../plugin.js";
import { manifest } from "../manifest.js";
import { SPACE_SERVICE } from "../service-keys.js";
import type { SpaceManager } from "../service.js";
import { fixture } from "./helpers.js";

async function install() {
  const f = await fixture();
  await f.service.dispose();
  const root = await createCordisRoot(),
    texts = new Set<string>();
  root.context.provide?.("space.roster", f.roster);
  root.context.provide?.("space.board", createBoardSkeleton());
  root.context.provide?.("actspace.host.session", { dataRoot: f.root, workspaceRoot: "/workspace" });
  root.context.provide?.("session.runtime", {});
  root.context.provide?.("context.texts", {
    register: (entry: { id: string }) => {
      texts.add(entry.id);
      return () => {
        texts.delete(entry.id);
      };
    },
  });
  // There is deliberately no agent.runtime yet: shared services must mount first.
  await root.mount("space-test", ({ context }) => apply(context!));
  return { root, texts, original: f.detail.space, service: root.getService<SpaceManager>(SPACE_SERVICE.id)! };
}
describe("Space plugin lifecycle", () => {
  it("matches its manifest, mounts before runtime, and isolates two installed copies", async () => {
    expect([...inject]).toEqual([...(manifest.behaviors[0]?.injects ?? [])]);
    expect(manifest.behaviors[0]?.provides).toEqual([SPACE_SERVICE.id]);
    const one = await install(),
      two = await install();
    try {
      await one.service.update(one.original.id, { name: "Only one" });
      expect(await two.service.get(one.original.id)).toBeNull();
      expect((await two.service.list())[0].name).toBe("Build");
      expect(one.texts.has("message/space/result/done")).toBe(true);
    } finally {
      await one.root.dispose();
      await two.root.dispose();
    }
    expect(one.texts.size).toBe(0);
    expect(two.texts.size).toBe(0);
  });
});
