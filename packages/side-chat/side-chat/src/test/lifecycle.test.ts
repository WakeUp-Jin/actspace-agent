import { ContextTextRegistry } from "../../../../context/context-texts/src/registry.js";
import { describe, expect, it } from "vitest";
import { createCordisRoot, emitNotification } from "@actspace/cordis-adapter";
import { PromptExtensionRegistry } from "@actspace/prompt";
import { apply, type SideChatService } from "../plugin.js";
import { manifest } from "../manifest.js";
import { PROMPT_ID } from "../prompt.js";

describe("side chat prompt lifecycle", () => {
  it("registers the boundary prompt only for side chats and removes it on dispose", async () => {
    const root = await createCordisRoot();
    root.context.provide?.("context.texts", new ContextTextRegistry());
    const extensions = new PromptExtensionRegistry();
    const lineage = (origin: string | null) => origin === null ? null : { parentSessionId: "main", parentBoundarySeq: 3, origin, delegationDepth: 0 };
    const open = new Map([["main", lineage(null)], ["side", lineage("side-chat")], ["fork", lineage("fork")]]);
    root.context.provide?.("actspace.host.prompt", { workspaceRoot: "/fixture", extensions });
    root.context.provide?.("session.runtime", { getOpen: (id: string) => open.has(id) ? { header: { sessionId: id, lineage: open.get(id) } } : undefined });
    await root.mount("side-chat-test", ({ context }) => { apply(context!); });
    const service = root.getService<SideChatService>("side-chat")!;
    try {
      expect(manifest.contributions.services).toEqual(["side-chat"]);
      for (const sessionId of ["main", "side", "fork"]) emitNotification(root.context, "session/created", { sessionId });
      emitNotification(root.context, "session/created", { sessionId: "side" });
      const sources = (id: string) => extensions.list(id, `main:${id}`, "main").map(source => source.id);
      expect(sources("side")).toEqual([PROMPT_ID]);
      expect(sources("main")).toEqual([]);
      expect(sources("fork")).toEqual([]);
      emitNotification(root.context, "session/disposed", { sessionId: "side", outcome: { ok: true } });
      expect(sources("side")).toEqual([]);
      expect(service.isAttached("side")).toBe(false);
      emitNotification(root.context, "session/created", { sessionId: "side" });
      expect(sources("side")).toEqual([PROMPT_ID]);
    } finally { await root.dispose(); }
    expect(extensions.list("side", "main:side", "main")).toEqual([]);
  });

  it("two Harness copies do not interfere: each side chat gets the prompt from the Harness that runs its Agent (V1-02 §5)", async () => {
    const extensions = new PromptExtensionRegistry();
    const lineage = { parentSessionId: "main", parentBoundarySeq: 3, origin: "side-chat", delegationDepth: 0 };
    const owners = new Map<string, string | undefined>([["base-side", undefined], ["inherited-side", "agt_main"], ["a-side", "agt_a"], ["b-side", "agt_b"]]);
    const runtime = {
      getOpen: (id: string) => owners.has(id) ? { header: { sessionId: id, lineage } } : undefined,
      snapshot: (session: { header: { sessionId: string } }) => ({ ownerAgentId: owners.get(session.header.sessionId) }),
    };
    const mountCopy = async (harnessId: string | undefined) => {
      const root = await createCordisRoot();
      root.context.provide?.("context.texts", new ContextTextRegistry());
      root.context.provide?.("actspace.host.prompt", { workspaceRoot: "/fixture", extensions });
      root.context.provide?.("session.runtime", runtime);
      await root.mount("side-chat-test", ({ context }) => { apply(context!, harnessId === undefined ? {} : { harnessId }); });
      return { root, service: root.getService<SideChatService>("side-chat")! };
    };
    const base = await mountCopy("main"), a = await mountCopy("agt_a"), b = await mountCopy("agt_b");
    try {
      // Every copy hears every session; only the owner's copy registers it.
      for (const copy of [base, a, b]) for (const sessionId of owners.keys()) emitNotification(copy.root.context, "session/created", { sessionId });
      expect([base.service.isAttached("base-side"), a.service.isAttached("base-side"), b.service.isAttached("base-side")]).toEqual([true, false, false]);
      expect([base.service.isAttached("inherited-side"), a.service.isAttached("inherited-side"), b.service.isAttached("inherited-side")]).toEqual([true, false, false]);
      expect([base.service.isAttached("a-side"), a.service.isAttached("a-side"), b.service.isAttached("a-side")]).toEqual([false, true, false]);
      expect([base.service.isAttached("b-side"), a.service.isAttached("b-side"), b.service.isAttached("b-side")]).toEqual([false, false, true]);
      for (const sessionId of owners.keys()) expect(extensions.list(sessionId, `main:${sessionId}`, "main").map(source => source.id)).toEqual([PROMPT_ID]);
      // One copy leaving takes only its own registrations.
      await a.root.dispose();
      expect(extensions.list("a-side", "main:a-side", "main")).toEqual([]);
      expect(extensions.list("b-side", "main:b-side", "main").map(source => source.id)).toEqual([PROMPT_ID]);
      expect(extensions.list("base-side", "main:base-side", "main").map(source => source.id)).toEqual([PROMPT_ID]);
    } finally { await base.root.dispose(); await b.root.dispose(); }
  });
});
