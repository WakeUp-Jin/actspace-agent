import { ContextTextRegistry } from "@actspace/context-texts";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CordisContextClass, type CordisContext } from "@actspace/cordis-adapter";
import { DesktopAppService } from "../service.js";
import * as textUtility from "../complete-text.js";
import { apply as mountTitles } from "../session-title.js";
import { TEXTS } from "../texts.js";

function fixture(initialTitle: string | null = null) {
  const agentTexts = new ContextTextRegistry();
  for (const entry of TEXTS) agentTexts.register(entry);
  const inspectCapability = vi.fn(async (_key: unknown, inspect: (texts: ContextTextRegistry) => unknown, _sessionId?: string) => inspect(agentTexts));
  let title = initialTitle;
  const events: { type: string; data: { title?: string } }[] = [];
  const append = vi.fn(async (event: typeof events[number]) => { events.push(event); if (event.type === "session/title-set") title = event.data.title ?? null; });
  const session = { append, appendMany: async (items: typeof events) => { for (const item of items) await append(item); }, flush: vi.fn(async () => undefined) };
  const snapshot = () => ({ metadata: { title }, sessionId: "session" });
  const run = vi.fn(async () => ({ sessionId: "session", snapshot: snapshot() }));
  const services = new Map<string, unknown>([
    ["llm.auxiliary-requests", { start: async () => ({ finish: async () => {} }) }],
    ["session.runtime", { resume: async () => session, snapshot }],
    ["agent.runtime", { runs: { inspectCapability, service: { submit: run, admit: async () => undefined }, configuration: () => ({ model: "main-model" }) } }], ["compaction.runtime", {}], ["llm.service", {}],
  ]);
  const ctx = new CordisContextClass();
    ctx.provide("context.texts", new ContextTextRegistry());
  for (const [id, value] of services) ctx.provide(id, value);
  mountTitles(ctx as CordisContext);
  const app = new DesktopAppService(ctx as CordisContext);
  let resolve!: (result: { text: string }) => void;
  let reject!: (error: Error) => void;
  const completion = new Promise<{ text: string }>((yes, no) => { resolve = yes; reject = no; });
  const complete = vi.fn((_input: Parameters<typeof app.completeText>[0]) => completion as ReturnType<typeof app.completeText>);
  vi.spyOn(textUtility, "completeText").mockImplementation((_llm, input) => complete(input));
  let sequence = 0;
  const submit = (input: { sessionId: string; content: import("@actspace/shared/runtime-v2").RuntimeJsonValue }) => app.submitTask(input.sessionId, `submission-${sequence++}`, input.content);
  return { submit, app, run, complete, resolve, reject, snapshot, session, events, agentTexts, inspectCapability };
}
afterEach(() => vi.restoreAllMocks());
const input = { sessionId: "session", content: "请帮我分析项目架构", model: "main-model" };

describe("first message session title", () => {
  it("reads the title policy through this Session's Harness, including the first request of an unloaded Agent", async () => {
    const f = fixture();
    f.agentTexts.registerBundles([{ name: "private", order: 0, files: [{ entryId: "prompt/session-title", path: "context/prompt/session-title.md", mode: "replace", text: "V3_TITLE_OVERRIDE" }] }]);
    await f.submit(input);
    await vi.waitFor(() => expect(f.complete).toHaveBeenCalledOnce());
    expect(f.complete.mock.calls[0][0].messages[0]).toEqual({ role: "system", content: "V3_TITLE_OVERRIDE" });
    expect(f.inspectCapability).toHaveBeenCalledWith(expect.objectContaining({ id: "context.texts" }), expect.any(Function), "session", { requireSession: true });
    f.resolve({ text: "V3_TITLE_OVERRIDE" });
    await vi.waitFor(() => expect(f.snapshot().metadata.title).toBe("V3_TITLE_OVERRIDE"));
    await f.app.dispose();
  });

  it("uses the existing first-message fallback if the Agent Harness cannot load, without a base-policy request", async () => {
    const f = fixture();
    f.inspectCapability.mockRejectedValue(new Error("Agent Harness unavailable"));
    await f.submit(input);
    await vi.waitFor(() => expect(f.snapshot().metadata.title).toBe(input.content));
    expect(f.complete).not.toHaveBeenCalled();
    await f.app.dispose();
  });

  it("generates once in the background and persists without awaiting the main reply", async () => {
    const f = fixture();
    await f.submit(input);
    expect(f.run).toHaveBeenCalledOnce();
    await vi.waitFor(() => expect(f.complete).toHaveBeenCalledOnce());
    expect(f.complete).toHaveBeenCalledWith(expect.objectContaining({ sessionId: "session", purpose: "utility", model: "main-model", auxiliary: { recorder: expect.any(Object), owner: { sessionId: "session", purpose: "session-title" } } }));
    await f.submit({ ...input, content: "第二条" });
    expect(f.complete).toHaveBeenCalledOnce();
    f.resolve({ text: '"项目架构分析"' });
    await vi.waitFor(() => expect(f.snapshot().metadata.title).toBe("项目架构分析"));
    expect(f.session.flush).toHaveBeenCalled();
    await f.submit(input);
    expect(f.complete).toHaveBeenCalledOnce();
    await f.app.dispose();
  });

  it.each(["手动标题", "New chat"])("preserves an explicitly assigned title: %s", async title => {
    const f = fixture(title);
    await f.submit(input);
    expect(f.complete).not.toHaveBeenCalled();
    expect(f.snapshot().metadata.title).toBe(title);
    await f.app.dispose();
  });

  it("does not overwrite a manual rename while generation is pending", async () => {
    const f = fixture();
    await f.submit(input);
    await vi.waitFor(() => expect(f.complete).toHaveBeenCalledOnce());
    await f.app.updateSessionMetadata("session", { title: "我的标题" });
    f.resolve({ text: "模型标题" });
    await f.app.dispose();
    expect(f.snapshot().metadata.title).toBe("我的标题");
    expect(f.events.filter(event => event.type === "session/title-set")).toHaveLength(1);
  });

  it("does not replace a manual rename when the provider fails", async () => {
    const f = fixture();
    await f.submit(input);
    await f.app.updateSessionMetadata("session", { title: "保留手动标题" });
    f.reject(new Error("provider unavailable"));
    await f.app.dispose();
    expect(f.snapshot().metadata.title).toBe("保留手动标题");
  });

  it("extracts text from multimodal input without sending images to the title task", async () => {
    const f = fixture();
    await f.submit({ ...input, content: [{ type: "text", text: "解释架构图" }, { type: "image", artifactId: "private-image" }] });
    expect(f.complete).toHaveBeenCalledWith(expect.objectContaining({ messages: expect.arrayContaining([{ role: "user", content: "解释架构图" }]) }));
    expect(JSON.stringify(f.complete.mock.calls)).not.toContain("private-image");
    f.resolve({ text: "架构图说明" });
    await vi.waitFor(() => expect(f.snapshot().metadata.title).toBe("架构图说明"));
    await f.app.dispose();
  });

  it("aborts outstanding generation on disposal without writing a late title", async () => {
    const f = fixture();
    await f.submit(input);
    const signal = f.complete.mock.calls[0][0].signal!;
    const disposal = f.app.dispose();
    expect(signal.aborted).toBe(true);
    f.resolve({ text: "过期标题" });
    await disposal;
    expect(f.events).toHaveLength(0);
  });

  it("falls back when the utility request reaches its deadline", async () => {
    vi.useFakeTimers();
    const f = fixture();
    f.complete.mockImplementation(({ signal }) => new Promise((_resolve, reject) => {
      signal!.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
    }));
    try {
      await f.submit(input);
      await vi.advanceTimersByTimeAsync(30_000);
      expect(f.snapshot().metadata.title).toBe(input.content);
      await f.app.dispose();
    } finally { vi.useRealTimers(); }
  });

  it.each(["failure", "empty"])("falls back to the first message on %s", async kind => {
    const f = fixture();
    await f.submit(input);
    await vi.waitFor(() => expect(f.complete).toHaveBeenCalledOnce());
    if (kind === "failure") f.reject(new Error("provider unavailable"));
    else f.resolve({ text: "   " });
    await vi.waitFor(() => expect(f.snapshot().metadata.title).toBe(input.content));
    await f.app.dispose();
  });
});
