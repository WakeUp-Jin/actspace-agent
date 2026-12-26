import { describe, expect, it, vi } from "vitest";
import { CordisContextClass, emitNotification } from "@actspace/cordis-adapter";
import { SkillCatalog } from "@actspace/skill";
import { SystemPromptService } from "../plugin.js";
import { emptyRuntimePromptSource, type RuntimePromptSource } from "../host-context.js";
import { contribute } from "../context-source-support.js";
import { ContextTextRegistry } from "../../../context-texts/src/registry.js";
import { createSelectedSkillContributor } from "../skills/contributor.js";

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
  it("applies current disabled ids and old display names to the merged catalog once per turn", async () => {
    const ctx = new CordisContextClass(), texts = new ContextTextRegistry();
    const file = { name: "本机卡片", id: "local-card", path: "/cards/SKILL.md", source: "actspace-home",
      contentDigest: "local", description: "本机", fileText: "---\nname: local-card\ndescription: 本机\n---\nBody" };
    const skills = new SkillCatalog([file, { ...file, name: "project", id: "proj", source: ".agents/skills" }]);
    const bundle = (label: string) => ({ name: "notes", root: "/notes", order: 0, files: [], skills: [{
      entryId: "skills/review", path: "context/skills/review/SKILL.md", description: label,
      text: `---\nname: review\ndescription: ${label}\n---\nBody`,
    }] });
    texts.registerBundles([bundle("before")]);
    const host = { workspaceRoot: "/work", resolveSource: () => ({ ...emptyRuntimePromptSource(), skills }),
      disabledSkillIds: vi.fn(() => ["本机卡片", "review"]) };
    const prompt = new SystemPromptService(ctx, emptyRuntimePromptSource(), host, texts);
    const start = (id: string) => prompt.resolveForTurn("/work", id, false, "session");
    try {
      const first = await start("one");
      expect(first.skills.list().map(item => item.id)).toEqual(["proj"]);
      expect(texts.entry("skills/local-card")).toBeDefined();
      expect(host.disabledSkillIds).toHaveBeenCalledTimes(1);
      host.disabledSkillIds.mockReturnValue(["proj"]);
      expect(await start("one")).toBe(first);
      expect(host.disabledSkillIds).toHaveBeenCalledTimes(1);
      texts.registerBundles([bundle("after")]);
      expect((await start("one")).skills.get("review")).toBeUndefined();
      const next = await start("two");
      expect(next.skills.list().map(item => item.id)).toEqual(["local-card", "review"]);
      expect(next.skills.get("review")?.description).toBe("after");
      expect(host.disabledSkillIds).toHaveBeenCalledTimes(2);
      await expect(createSelectedSkillContributor(next.skills, "scope", ["proj"]).resolve({} as never)).rejects.toThrow("proj");
    } finally { await ctx.fiber.dispose(); }
  });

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

  it("tells the Host which session asks, so it can add the rules that belong to that session", async () => {
    const ctx = new CordisContextClass();
    const resolveSource = vi.fn((_root: string, _sessionId?: string) => emptyRuntimePromptSource());
    const resolveUserSource = vi.fn((_sessionId?: string) => emptyRuntimePromptSource());
    const prompt = new SystemPromptService(ctx, emptyRuntimePromptSource(), { workspaceRoot: "/work", resolveSource, resolveUserSource });
    try {
      await prompt.resolveForTurn("/work", "turn", false, "member");
      await prompt.resolveForTurn("/work", "turn", true, "talker");
      expect(resolveSource.mock.calls).toEqual([["/work", "member"]]);
      expect(resolveUserSource.mock.calls).toEqual([["talker"]]);
    } finally { await ctx.fiber.dispose(); }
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
