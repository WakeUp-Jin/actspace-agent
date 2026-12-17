import { describe, expect, it, vi } from "vitest";
import { PROMPT_HOST_PORT } from "@actspace/prompt";
import { HARNESS_ENGINEER_PROMPT, HARNESS_ENGINEER_PROMPT_ID } from "../engineer-prompt.js";
import { HARNESS_ENGINEER_SESSIONS_VIEW, HarnessEngineerPrompt } from "../prompt-plugin.js";

function fakeContext(headers: Record<string, { harnessEngineer?: { runId: string } }>, owners: Record<string, string | undefined> = {}) {
  const handlers = new Map<string, (payload: { sessionId: string }) => void>();
  const registered: Array<{ sessionId: string; contribution: { id: string; get(context: unknown, write: (value: unknown) => void): void } }> = [];
  const removed: string[] = [];
  const extensions = { registerMainSession: (sessionId: string, contribution: never) => { registered.push({ sessionId, contribution }); return () => { removed.push(sessionId); }; } };
  const services = new Map<string, unknown>([
    [HARNESS_ENGINEER_SESSIONS_VIEW.id, { getOpen: (id: string) => (headers[id] ? { header: { sessionId: id, ...headers[id] } } : undefined), snapshot: (session: { header: { sessionId: string } }) => ({ ownerAgentId: owners[session.header.sessionId] }) }],
    [PROMPT_HOST_PORT.id, { extensions }],
  ]);
  const ctx = {
    get: (id: string) => services.get(id),
    on: (name: string, handler: (payload: { sessionId: string }) => void) => { handlers.set(name, handler); return () => handlers.delete(name); },
  };
  return { ctx: ctx as never, handlers, registered, removed };
}

describe("harness engineer prompt", () => {
  it("registers the prompt only in sessions that carry the engineer marker", () => {
    const { ctx, handlers, registered, removed } = fakeContext({ engineer: { harnessEngineer: { runId: "r1" } }, normal: {} });
    const prompt = new HarnessEngineerPrompt(ctx);
    handlers.get("session/created")!({ sessionId: "normal" });
    handlers.get("session/created")!({ sessionId: "unknown" });
    expect(registered).toEqual([]);
    handlers.get("session/created")!({ sessionId: "engineer" });
    expect(registered.map((entry) => entry.sessionId)).toEqual(["engineer"]);
    expect(prompt.isAttached("engineer")).toBe(true);
    expect(prompt.isAttached("normal")).toBe(false);
    const write = vi.fn();
    registered[0]!.contribution.get({}, write);
    expect(HARNESS_ENGINEER_PROMPT_ID).toBe("harness-engineer/v1");
    expect(write.mock.calls[0]![0]).toMatchObject({
      system: { sections: [{ id: HARNESS_ENGINEER_PROMPT_ID, entry: { id: "system/harness-engineer/v1" } }] },
    });
    handlers.get("session/disposed")!({ sessionId: "engineer" });
    expect(removed).toEqual(["engineer"]);
    expect(prompt.isAttached("engineer")).toBe(false);
  });

  it("uses three inputs and looks up the target's text when deciding what to change", () => {
    expect(HARNESS_ENGINEER_PROMPT).toContain("会话、Harness 指标和改进历史");
    expect(HARNESS_ENGINEER_PROMPT).toContain("先看用户不满意的地方");
    expect(HARNESS_ENGINEER_PROMPT).toContain("用 `harness_inspect` 的 `context`");
    expect(HARNESS_ENGINEER_PROMPT).not.toContain("上下文现状");
  });

  it("separates analysis from editing and delegates batches by default", () => {
    expect(HARNESS_ENGINEER_PROMPT).toContain("## 分析会话");
    expect(HARNESS_ENGINEER_PROMPT).toContain("默认把会话分批交给子 Agent 阅读");
    expect(HARNESS_ENGINEER_PROMPT).toContain("子 Agent 只读会话");
    expect(HARNESS_ENGINEER_PROMPT).toContain("你自己动手修改");
  });

  it("asks for firsthand evidence without suggesting a conclusion", () => {
    expect(HARNESS_ENGINEER_PROMPT).toContain("只交回证据，不下结论");
    expect(HARNESS_ENGINEER_PROMPT).toContain("哪个会话、哪一段、发生了什么，附上原话");
    expect(HARNESS_ENGINEER_PROMPT).toContain("不要让子 Agent 验证你的猜想");
  });

  it("requires the engineer to group recurring problems and verify the original passages", () => {
    expect(HARNESS_ENGINEER_PROMPT).toContain("你自己归并多个会话里反复出现的问题");
    expect(HARNESS_ENGINEER_PROMPT).toContain("只出现一次的不改");
    expect(HARNESS_ENGINEER_PROMPT).toContain("决定修改前，回到原会话核对关键段落");
  });

  it("leaves repository procedures to AGENTS.md and separates registration from copying", () => {
    expect(HARNESS_ENGINEER_PROMPT).toContain("进插件仓库先读它的 `AGENTS.md`。");
    expect(HARNESS_ENGINEER_PROMPT).not.toMatch(/git|worktree|分支|提交|检查/i);
    expect(HARNESS_ENGINEER_PROMPT).toContain("用 `plugin_edit_start` 登记");
    expect(HARNESS_ENGINEER_PROMPT).toContain("用 `plugin_edit_copy` 复制");
  });

  it("requires session and metric evidence in every plan, including small edits", () => {
    expect(HARNESS_ENGINEER_PROMPT).toContain("改动较大时，先写设计规范，列出问题、会话证据、指标和改法。每次改动都写执行计划，写上来源会话和相关数字。");
  });

  it("keeps the scope, evidence and evaluation rules for proposed changes", () => {
    for (const phrase of [
      "Worker Agent", "工具插件", "辅助插件", "停用", "常驻文本", "references/context.md",
      "plugin_edit_submit", "reason", "evidence", "sessionId", "model", "replay",
      "评估变差", "需要更新", "plugin_edit_discard", "不出评估题",
    ]) expect(HARNESS_ENGINEER_PROMPT).toContain(phrase);
    expect(HARNESS_ENGINEER_PROMPT).toContain("`summary` 是标题，只写改了什么，不超过 40 个字。问题和原因写进 `reason`。");
    expect(HARNESS_ENGINEER_PROMPT).not.toMatch(/已过期|\{\{[^{}\s]+\}\}/);
  });

  it("two Harness copies do not interfere: a session gets the prompt only from the copy of the Harness that runs its Agent (V1-02 §5)", () => {
    const headers = { base: { harnessEngineer: { runId: "r1" } }, a: { harnessEngineer: { runId: "r2" } }, b: { harnessEngineer: { runId: "r3" } } };
    const owners = { base: undefined, a: "agt_a", b: "agt_b" };
    const copies = [["main", fakeContext(headers, owners)], ["agt_a", fakeContext(headers, owners)], ["agt_b", fakeContext(headers, owners)]] as const;
    const prompts = copies.map(([harnessId, copy]) => new HarnessEngineerPrompt(copy.ctx, { harnessId }));
    for (const [, copy] of copies) for (const sessionId of ["base", "a", "b"]) copy.handlers.get("session/created")!({ sessionId });
    expect(copies.map(([, copy]) => copy.registered.map(entry => entry.sessionId))).toEqual([["base"], ["a"], ["b"]]);
    prompts[1]!.dispose();
    expect(copies[1]![1].removed).toEqual(["a"]);
    expect(copies[0]![1].removed).toEqual([]);
    expect(copies[2]![1].removed).toEqual([]);
    expect(prompts[0]!.isAttached("base")).toBe(true);
    // Without a Harness id (a Host row) every session is served, as before.
    const host = fakeContext(headers, owners);
    new HarnessEngineerPrompt(host.ctx);
    for (const sessionId of ["base", "a", "b"]) host.handlers.get("session/created")!({ sessionId });
    expect(host.registered.map(entry => entry.sessionId)).toEqual(["base", "a", "b"]);
  });
});
