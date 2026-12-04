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
    expect(JSON.stringify(write.mock.calls[0]![0])).toContain(HARNESS_ENGINEER_PROMPT_ID);
    handlers.get("session/disposed")!({ sessionId: "engineer" });
    expect(removed).toEqual(["engineer"]);
    expect(prompt.isAttached("engineer")).toBe(false);
  });

  it("states the engineer's job, the four kinds of output, and what to do with worse or expired edits", () => {
    for (const phrase of ["改进当前的 Harness", "上下文改动", "工具插件", "辅助插件", "停用一个插件", "reason", "evidence", "sessionId", "被用户拒绝过的", "子 Agent", "评估变差", "plugin_edit_discard", "已过期", "不出评估题"]) {
      expect(HARNESS_ENGINEER_PROMPT).toContain(phrase);
    }
  });

  it("tells the engineer how to choose and write a context change, using names the code accepts", () => {
    for (const phrase of [
      "能用上下文改动解决的，不写代码", "常驻文本", "8000", "tool/read_file/description",
      "`harness_inspect`", "`context`", "`entry`", "`mode: append`", "`mode: replace`", "`base`", "基于旧版默认文本",
      "`replay`", "`model`", "references/context.md", "message/plugin-edit/submit", "「修改名：」",
      "一次运行改谁", "Worker Agent", "bundle:<包名>", "先复制一份",
    ]) expect(HARNESS_ENGINEER_PROMPT).toContain(phrase);
    // The prompt is a text entry without variables: a literal {{name}} would count as an undeclared variable in an override.
    expect(HARNESS_ENGINEER_PROMPT).not.toMatch(/\{\{[^{}\s]+\}\}/);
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
