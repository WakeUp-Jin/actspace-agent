import { describe, expect, it, vi } from "vitest";
import { CordisContextClass, emitNotification } from "@actspace/cordis-adapter";
import { SkillCatalog } from "@actspace/skill";
import { SystemPromptService } from "../plugin.js";
import { emptyRuntimePromptSource, type RuntimePromptSource } from "../host-context.js";
import { contribute } from "../context-source-support.js";

function fixture() {
  const ctx = new CordisContextClass();
  const load = vi.fn<() => RuntimePromptSource | Promise<RuntimePromptSource>>(() => ({ ...emptyRuntimePromptSource(), skills: new SkillCatalog() }));
  const prompt = new SystemPromptService(ctx, emptyRuntimePromptSource(), { workspaceRoot: "/work", resolveSource: load });
  // Inspect ownership without keeping returned sources alive in the test itself.
  const cache = (prompt as unknown as { cache: Map<string, unknown> }).cache;
  const resolve = (sessionId: string, turnId: string, chat = false) =>
    prompt.resolveForTurn("/work", turnId, chat, sessionId);
  const end = (sessionId: string, turnId: string, reason = "completed") => emitNotification(ctx, "session/event", { type: "turn/end", data: { turnId, reason } }, { sessionId });
  return { ctx, prompt, load, cache, resolve, end };
}

describe("prompt turn cache ownership", () => {
  it.each(["completed", "step-limit", "failed", "aborted", "interrupted", "forked"])("releases ended sources for %s without accumulating rounds", async reason => {
    const f = fixture();
    try {
      for (let round = 0; round < 30; round++) {
        const turn = `turn-${round}`;
        const first = await f.resolve("session", turn);
        expect(await f.resolve("session", turn)).toBe(first);
        expect(f.load).toHaveBeenCalledTimes(round + 1);
        expect(f.cache.size).toBe(1);
        f.end("session", turn, reason);
        expect(f.cache.size).toBe(0);
      }
    } finally { await f.ctx.fiber.dispose(); }
  });

  it("keeps overlapping turns and another session's copied turn id stable", async () => {
    const f = fixture();
    try {
      const parent = await f.resolve("parent", "same-id");
      const other = await f.resolve("other", "another-turn");
      f.end("fork", "same-id", "forked");
      expect(await f.resolve("parent", "same-id")).toBe(parent);
      const child = await f.resolve("fork", "same-id");
      expect(child).not.toBe(parent);
      f.end("fork", "same-id");
      expect(f.cache.size).toBe(2);
      expect(await f.resolve("parent", "same-id")).toBe(parent);
      expect(await f.resolve("other", "another-turn")).toBe(other);
      f.end("parent", "same-id");
      f.end("other", "another-turn");
      expect(f.cache.size).toBe(0);
    } finally { await f.ctx.fiber.dispose(); }
  });

  it("shares in-flight loads and releases both Agent and Chat variants only at the terminal fact", async () => {
    const f = fixture();
    let release!: () => void;
    const waiting = new Promise<void>(resolve => { release = resolve; });
    const source = emptyRuntimePromptSource();
    f.load.mockImplementationOnce(async () => { await waiting; return source; });
    try {
      const first = f.resolve("session", "turn");
      const second = f.resolve("session", "turn");
      expect(f.load).toHaveBeenCalledTimes(1);
      emitNotification(f.ctx, "session/event", { type: "step/end", data: { turnId: "turn" } }, { sessionId: "session" });
      expect(f.cache.size).toBe(1);
      release();
      expect(await first).toBe(await second);
      await f.resolve("session", "turn", true);
      expect(f.cache.size).toBe(2);
      f.end("session", "turn");
      expect(f.cache.size).toBe(0);
    } finally { release(); await f.ctx.fiber.dispose(); }
  });

  it("passes Session ownership from the production Context source adapter", async () => {
    const f = fixture();
    vi.spyOn(f.prompt, "createCoreContributors").mockReturnValue([]);
    try {
      const context = { request: { sessionId: "session", turnId: "turn" }, status: { plugins: {} } };
      await contribute({ workspaceRoot: "/work", prompt: f.prompt, scope: {} } as never, context as never, "actspace.context-rules", () => true, () => {});
      expect(f.cache.size).toBe(1);
      f.end("other-session", "turn");
      expect(f.cache.size).toBe(1);
      f.end("session", "turn");
      expect(f.cache.size).toBe(0);
    } finally { await f.ctx.fiber.dispose(); }
  });

  it("retains the 256-entry fallback when terminal notifications never arrive", async () => {
    const f = fixture();
    try {
      for (let round = 0; round < 300; round++) await f.resolve("session", `turn-${round}`);
      expect(f.cache.size).toBe(256);
      const last = await f.resolve("session", "turn-299");
      expect(await f.resolve("session", "turn-299")).toBe(last);
      expect(f.load).toHaveBeenCalledTimes(300);
    } finally { await f.ctx.fiber.dispose(); }
  });
});
