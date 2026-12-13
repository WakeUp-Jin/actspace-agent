import { afterEach, expect, it, vi } from "vitest";
import { EMPTY_LLM_USAGE, LlmRouteRegistry, LlmService, type LlmAdapterDispatchInput } from "@actspace/llm-service";
import { observeSessionTitles } from "./session-title.js";

afterEach(() => vi.useRealTimers());

function fixture(answer: () => Promise<string>) {
  const llm = new LlmService(new LlmRouteRegistry(), { resolve: async () => ({}) });
  const calls: LlmAdapterDispatchInput[] = [];
  const route = llm.register({ routeId: "utility", providerId: "test", modelPattern: "*", credentialRef: "test", defaults: {},
    adapter: { adapterVersion: "test", dispatch: async call => {
      calls.push(call);
      const text = await answer();
      return (async function* () {
        yield { type: "done" as const, stopReason: "stop", usage: EMPTY_LLM_USAGE, content: [{ type: "text" as const, text }] };
      })();
    } },
  });
  const listeners = new Map<string, (value: unknown) => void>();
  const finish = vi.fn(async () => {});
  const session = { append: vi.fn(async (_event: unknown) => ({ seq: 42 })), flush: vi.fn(async (_seq: number) => {}) };
  const metadata = { title: null as string | null };
  let pinned!: (id: string) => boolean;
  const services = new Map<string, unknown>([
    ["llm.service", llm],
    ["llm.auxiliary-requests", { start: async () => ({ finish }) }],
    ["session.runtime", { snapshot: () => ({ metadata }), requestSweep: () => {}, addPin: (pin: typeof pinned) => { pinned = pin; return () => {}; } }],
  ]);
  const stop = observeSessionTitles({
    get: id => services.get(id),
    on(name, listener) {
      listeners.set(String(name), listener as (value: unknown) => void);
      return () => listeners.delete(String(name));
    },
  }, async () => () => "Title prompt");
  function send(content: unknown, extra = {}) {
    listeners.get("application/run-preparing")!({ session, snapshot: { metadata, ...extra }, input: { sessionId: "s", content } });
  }
  return { metadata, calls, session, finish, send, stop, pinned: () => pinned("s"), active: () => route.registration.leaseOwner.activeLeases,
    rename: () => listeners.get("application/title-changing")!({ sessionId: "s" }) };
}

it.each(["error", "blank", "timeout"])("persists a short first sentence on %s and releases the Session", async mode => {
  vi.useFakeTimers();
  const f = fixture(async () => {
    if (mode === "error") throw new Error("Unavailable");
    if (mode === "timeout") return new Promise<string>(() => {});
    return " “ ” ";
  });
  f.send("  介绍一下这座城。有哪些景点？");
  expect(f.pinned()).toBe(true);
  await vi.advanceTimersByTimeAsync(0);
  if (mode === "timeout") {
    expect(f.session.append).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(f.calls[0]!.signal.aborted).toBe(true);
    expect(f.finish).toHaveBeenCalledWith(expect.objectContaining({ status: "aborted" }));
  }
  expect(f.session.append).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ type: "session/title-set", data: { title: "介绍一下这座城。" } }));
  expect(f.session.flush).toHaveBeenCalledWith(42);
  expect(f.pinned()).toBe(false);
  expect(f.active()).toBe(0);
  await f.stop();
});

it.each(["rename", "shutdown"])("cancels a non-cooperative provider on %s without writing a fallback", async mode => {
  vi.useFakeTimers();
  const f = fixture(() => new Promise<string>(() => {}));
  f.send("不应写入");
  await vi.advanceTimersByTimeAsync(0);
  expect(f.active()).toBe(1);
  if (mode === "rename") {
    f.rename();
    expect(f.calls[0]!.signal.aborted).toBe(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(f.pinned()).toBe(false);
  }
  await f.stop();
  expect(f.active()).toBe(0);
  expect(f.finish).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ status: "aborted" }));
  expect(f.session.append).not.toHaveBeenCalled();
});

it("skips explicit names, internal work and attachment-only input, then checks the live title again before writing", async () => {
  vi.useFakeTimers();
  const f = fixture(async () => "自动标题");
  for (const title of ["New chat", "新会话", "自定义标题"]) f.send("第一条", { metadata: { title } });
  f.send("内部消息", { space: {} });
  f.send("内部消息", { harnessEngineer: {} });
  f.send("委派", { lineage: { origin: "delegation" } });
  f.send("侧边对话", { lineage: { origin: "side-chat", parentSessionId: "p" } });
  f.send({ kind: "composer-task", original: { userInput: " " }, prepared: [{ type: "text", text: "文件内容" }] });
  f.send({ kind: "composer-task", original: { sender: "other" }, prepared: "内部任务" });
  expect(f.pinned()).toBe(false);
  f.send("文".repeat(5000));
  f.metadata.title = "手动标题";
  await vi.advanceTimersByTimeAsync(0);
  expect(f.calls).toHaveLength(1);
  expect(f.calls[0]!.request.messages[1]?.content).toBe("文".repeat(4000));
  expect(f.session.append).not.toHaveBeenCalled();
  await f.stop();
});
