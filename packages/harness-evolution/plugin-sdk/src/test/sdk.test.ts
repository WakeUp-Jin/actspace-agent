import { describe, expect, it } from "vitest";
import {
  createCordisRoot,
  emitNotification,
  serialDispatch,
  waterfallDispatch,
  type CordisActivationScope,
  type CordisContext,
  type CordisMountOptions,
  type CordisRootHandle,
} from "@actspace/cordis-adapter";
import { apply as applyAssembly, CONTEXT_ASSEMBLY_SERVICE } from "@actspace/context-assembly";
import { apply as applyTexts } from "@actspace/context-texts/plugin";
import { apply as applyTools, TOOL_RUNTIME_SERVICE, type ToolExecutionContext } from "@actspace/tool-runtime";
import type { Context } from "@actspace/context-engine";
import {
  defineService,
  getService,
  notify,
  onAgentPreStep,
  onAgentRequest,
  onAgentRequestError,
  onLlmStream,
  onNotification,
  onToolExecute,
  onToolPostExecute,
  onToolPreExecute,
  onTurnStopping,
  provideContextSource,
  provideService,
  registerTool,
  requireService,
  toolError,
  defineTool,
  definePlugin,
  toolPermission,
  toolText,
} from "../index.js";

/** 真实的 Cordis 根 context，带上真实的工具运行时和上下文组装服务。 */
async function withRoot<T>(run: (root: CordisRootHandle) => Promise<T>): Promise<T> {
  const root = await createCordisRoot();
  applyTexts(root.context);
  applyTools(root.context);
  applyAssembly(root.context);
  try { return await run(root); } finally { await root.dispose(); }
}

/** 把一个函数当作插件挂上去，拿到它的 context，和自写插件的 `apply(ctx)` 一样。 */
async function mountPlugin(root: CordisRootHandle, entryId: string, apply: (ctx: CordisContext) => void | Promise<void>, options: CordisMountOptions = {}): Promise<void> {
  await root.mount(entryId, async (scope: CordisActivationScope) => {
    if (scope.context === undefined) throw new Error("the activation scope has no context");
    await apply(scope.context);
  }, options);
}

const SCHEMA = { type: "object", properties: { text: { type: "string" } }, required: ["text"], additionalProperties: false } as const;

/** 这些测试直接调用注册表里的执行入口，工具体不读上下文，所以给一个空壳。 */
function executionContext(): ToolExecutionContext {
  return {} as ToolExecutionContext;
}

describe("registerTool", () => {
  it("registers a definition with safe defaults and runs the body", async () => {
    await withRoot(async (root) => {
      await mountPlugin(root, "custom.t.echo", (ctx) => {
        registerTool(ctx, {
          pluginId: "custom.t",
          name: "echo",
          description: "Echo the text back",
          inputSchema: SCHEMA,
          execute: (args) => `echo: ${String(args.text)}`,
        });
      }, { inject: ["tools.runtime"] });
      const tools = getService(root.context, TOOL_RUNTIME_SERVICE)!;
      const captured = tools.registry.capture("echo");
      expect(captured.definition).toMatchObject({
        abiVersion: 2, pluginId: "custom.t", name: "echo", definitionVersion: 1, resultSchemaVersion: 1,
        modes: ["agent"], concurrency: "exclusive", effects: [], sensitiveArgumentPaths: [],
      });
      const result = await captured.executor.execute({ text: "hi" }, executionContext());
      expect(result).toEqual({ status: "completed", modelOutput: [{ type: "text", text: "echo: hi" }], summary: "echo: hi" });
    });
  });

  it("asks on every call when no permission is declared, and the approval cannot be remembered", async () => {
    await withRoot(async (root) => {
      await mountPlugin(root, "custom.t.ask", (ctx) => {
        registerTool(ctx, { pluginId: "custom.t", name: "ask_tool", description: "d", inputSchema: SCHEMA, execute: () => "ok" });
      }, { inject: ["tools.runtime"] });
      const tools = getService(root.context, TOOL_RUNTIME_SERVICE)!;
      const permission = tools.registry.capture("ask_tool").permission;
      const context = { mode: "agent", workspaceRoot: "/workspace", hostCapabilities: [] } as const;
      expect(await permission.evaluate({ text: "x" }, [], context)).toMatchObject({ kind: "ask", risk: "medium", reusable: false });
    });
  });

  it("honours an explicit allow and a custom contract", async () => {
    const context = { mode: "agent", workspaceRoot: "/workspace", hostCapabilities: [] } as const;
    expect(await toolPermission("t", "allow").evaluate({}, [], context)).toEqual({ kind: "allow" });
    const custom = { extractResources: () => [], evaluate: () => ({ kind: "deny", code: "NO", reason: "never" }) } as const;
    expect(toolPermission("t", custom)).toBe(custom);
    expect(await custom.evaluate()).toMatchObject({ kind: "deny" });
  });

  it("passes the declared fields through to the definition", async () => {
    await withRoot(async (root) => {
      await mountPlugin(root, "custom.t.full", (ctx) => {
        registerTool(ctx, {
          pluginId: "custom.t", name: "full", description: "d", inputSchema: SCHEMA, definitionVersion: 3,
          modes: ["chat", "agent"], concurrency: "read-only", sensitiveArgumentPaths: ["/text"],
          effects: [{ capabilityId: "filesystem.read", mode: "read", resourceScope: null }],
          execute: () => toolError("BOOM", "boom\nsecond line", { retryable: true }),
        });
      }, { inject: ["tools.runtime"] });
      const tools = getService(root.context, TOOL_RUNTIME_SERVICE)!;
      const captured = tools.registry.capture("full");
      expect(captured.definition).toMatchObject({
        definitionVersion: 3, modes: ["chat", "agent"], concurrency: "read-only", sensitiveArgumentPaths: ["/text"],
        effects: [{ capabilityId: "filesystem.read", mode: "read", resourceScope: null }],
      });
      expect(await captured.executor.execute({ text: "x" }, executionContext())).toEqual({
        status: "failed",
        modelOutput: [{ type: "text", text: "boom\nsecond line" }],
        summary: "boom",
        failure: { code: "BOOM", message: "boom\nsecond line", retryable: true },
      });
    });
  });

  it("reports the tool name when the name is invalid or taken", async () => {
    await withRoot(async (root) => {
      await mountPlugin(root, "custom.t.dup", (ctx) => {
        registerTool(ctx, { pluginId: "custom.t", name: "dup", description: "d", inputSchema: SCHEMA, execute: () => "a" });
        expect(() => registerTool(ctx, { pluginId: "custom.t", name: "dup", description: "d", inputSchema: SCHEMA, execute: () => "b" })).toThrow(/Duplicate tool name dup/);
        expect(() => registerTool(ctx, { pluginId: "custom.t", name: "bad name", description: "d", inputSchema: SCHEMA, execute: () => "c" })).toThrow(/Tool name must match/);
      }, { inject: ["tools.runtime"] });
    });
  });

  it("fails with a message that names the tool when tools.runtime is missing", async () => {
    const root = await createCordisRoot();
    try {
      expect(() => registerTool(root.context, { pluginId: "custom.t", name: "lonely", description: "d", inputSchema: SCHEMA, execute: () => "a" })).toThrow("registerTool(lonely) requires tools.runtime.");
    } finally { await root.dispose(); }
  });

  it("removes the tool when the plugin goes away", async () => {
    const root = await createCordisRoot();
    applyTexts(root.context);
    applyTools(root.context);
    await mountPlugin(root, "custom.t.gone", (ctx) => {
      registerTool(ctx, { pluginId: "custom.t", name: "gone", description: "d", inputSchema: SCHEMA, execute: () => "a" });
    }, { inject: ["tools.runtime"] });
    const tools = getService(root.context, TOOL_RUNTIME_SERVICE)!;
    expect(tools.registry.listDefinitions().map(definition => definition.name)).toContain("gone");
    await root.dispose();
    expect(() => tools.registry.capture("gone")).toThrow(/not active/);
  });

  it("defineTool and definePlugin return what they are given, so they only add type checks", async () => {
    const spec = defineTool({ pluginId: "custom.t", name: "typed", description: "d", inputSchema: SCHEMA, execute: () => "ok" });
    const apply = definePlugin<{ readonly suffix: string }>((ctx, config) => { registerTool(ctx, { ...spec, name: `typed_${config.suffix}` }); });
    await withRoot(async (root) => {
      await mountPlugin(root, "custom.t.typed", (ctx) => apply(ctx, { suffix: "one" }), { inject: ["tools.runtime"] });
      expect(getService(root.context, TOOL_RUNTIME_SERVICE)!.registry.capture("typed_one").definition.name).toBe("typed_one");
    });
  });

  it("builds text results with a first-line summary", () => {
    expect(toolText("one\ntwo")).toEqual({ status: "completed", modelOutput: [{ type: "text", text: "one\ntwo" }], summary: "one" });
    expect(toolText("body", "custom summary").summary).toBe("custom summary");
    expect(toolText("x".repeat(200)).summary).toHaveLength(120);
  });
});

describe("tool hooks", () => {
  it("rewrites arguments before execution", async () => {
    await withRoot(async (root) => {
      await mountPlugin(root, "custom.t.pre", (ctx) => {
        onToolPreExecute(ctx, async (payload, next) => ({ ...(await next()), args: { ...payload.args, text: `${String(payload.args.text)}!` } }));
      });
      const patch = await waterfallDispatch(root.context, "tools/pre-execute", { callId: "c1", name: "echo", args: { text: "hi" }, definitionDigest: "d" }, () => ({}));
      expect(patch).toEqual({ args: { text: "hi!" } });
    });
  });

  it("wraps the tool body", async () => {
    await withRoot(async (root) => {
      await mountPlugin(root, "custom.t.exec", (ctx) => {
        onToolExecute(ctx, (payload) => ({ execute: async () => ({ ...(await payload.execute()), summary: "wrapped" }) }));
      });
      const body = { status: "completed", modelOutput: [], summary: "original" } as const;
      const patch = await waterfallDispatch(root.context, "tools/execute", { context: {} as ToolExecutionContext, execute: async () => body }, () => ({})) as { execute: () => Promise<{ summary: string }> };
      expect((await patch.execute()).summary).toBe("wrapped");
    });
  });

  it("decorates the output after the body", async () => {
    await withRoot(async (root) => {
      await mountPlugin(root, "custom.t.post", (ctx) => {
        onToolPostExecute(ctx, async (result, next) => ({ ...(await next()), summary: `${result.summary} (checked)` }));
      });
      const result = await waterfallDispatch(root.context, "tools/post-execute", { status: "completed", modelOutput: [], summary: "done" }, () => ({ status: "completed" as const, modelOutput: [], summary: "done" }));
      expect(result).toMatchObject({ summary: "done (checked)" });
    });
  });

  it("stops listening when the returned function is called", async () => {
    await withRoot(async (root) => {
      const calls: string[] = [];
      let off = (): void => {};
      await mountPlugin(root, "custom.t.off", (ctx) => {
        off = onToolPreExecute(ctx, async (_payload, next) => { calls.push("called"); return await next(); });
      });
      const payload = { callId: "c", name: "n", args: {}, definitionDigest: "d" };
      await waterfallDispatch(root.context, "tools/pre-execute", payload, () => ({}));
      off();
      await waterfallDispatch(root.context, "tools/pre-execute", payload, () => ({}));
      expect(calls).toEqual(["called"]);
    });
  });
});

describe("loop hooks", () => {
  const agent = { agentId: "main:test" };
  const base = { agent, requestId: "r1", turnId: "t1", stepId: "s1" };

  it("adds metadata to the step start", async () => {
    await withRoot(async (root) => {
      await mountPlugin(root, "custom.t.step", (ctx) => {
        onAgentPreStep(ctx, async (payload, next) => ({ ...(await next()), note: `step ${payload.stepIndex}` }));
      });
      const result = await waterfallDispatch(root.context, "agent/pre-step", { agent, agentRunId: "run", turnId: "t1", stepId: "s1", stepIndex: 2, mode: "agent" }, () => ({ stepIndex: 2 }));
      expect(result).toEqual({ stepIndex: 2, note: "step 2" });
    });
  });

  it("changes the request messages", async () => {
    await withRoot(async (root) => {
      await mountPlugin(root, "custom.t.request", (ctx) => {
        onAgentRequest(ctx, async (payload, next) => ({ ...(await next()), messages: payload.messages.slice(0, 1) }));
      });
      const payload = { ...base, routeId: "route", model: "m", attempt: 1, messages: [{ role: "user", content: "a" }, { role: "user", content: "b" }] as never, tools: [] };
      const plan = await waterfallDispatch(root.context, "agent/request", payload, () => ({})) as { messages: unknown[] };
      expect(plan.messages).toHaveLength(1);
    });
  });

  it("replaces the provider stream", async () => {
    await withRoot(async (root) => {
      await mountPlugin(root, "custom.t.stream", (ctx) => {
        onLlmStream(ctx, () => (async function* () { yield { type: "text-delta", text: "from plugin" } as never; })());
      });
      const payload = { ...base, request: {} as never, signal: new AbortController().signal };
      const stream = await waterfallDispatch(root.context, "llm/stream", payload, () => (async function* () { yield { type: "text-delta", text: "from provider" } as never; })()) as AsyncIterable<{ text: string }>;
      const seen: string[] = [];
      for await (const event of stream) seen.push(event.text);
      expect(seen).toEqual(["from plugin"]);
    });
  });

  it("decides what happens after a failed request", async () => {
    await withRoot(async (root) => {
      await mountPlugin(root, "custom.t.error", (ctx) => {
        onAgentRequestError(ctx, () => ({ kind: "abort" }));
      });
      const payload = { ...base, attempt: 1, failure: { message: "overloaded" } as never };
      expect(await waterfallDispatch(root.context, "agent/request-error", payload, () => undefined)).toEqual({ kind: "abort" });
    });
  });

  it("is told when a turn is about to end", async () => {
    await withRoot(async (root) => {
      const seen: string[] = [];
      await mountPlugin(root, "custom.t.stop", (ctx) => {
        onTurnStopping(ctx, (payload) => { seen.push(`${payload.reason}:${payload.stepCount}`); });
      });
      await serialDispatch(root.context, "agent/turn-stopping", { agent, agentRunId: "run", turnId: "t1", reason: "completed", stepCount: 3 });
      expect(seen).toEqual(["completed:3"]);
    });
  });
});

describe("notification events", () => {
  it("delivers the payload to observers", async () => {
    await withRoot(async (root) => {
      const seen: unknown[] = [];
      await mountPlugin(root, "custom.t.observe", (ctx) => {
        onNotification(ctx, "tools/result", payload => { seen.push(payload); });
      });
      emitNotification(root.context, "tools/result", { callId: "c1" });
      expect(seen).toEqual([{ callId: "c1" }]);
    });
  });

  it("notify publishes to every observer", async () => {
    await withRoot(async (root) => {
      const seen: string[] = [];
      await mountPlugin(root, "custom.t.a", (ctx) => { onNotification(ctx, "agent/status", payload => { seen.push(`a:${String(payload.state)}`); }); });
      await mountPlugin(root, "custom.t.b", (ctx) => { onNotification(ctx, "agent/status", payload => { seen.push(`b:${String(payload.state)}`); }); });
      notify(root.context, "agent/status", { state: "running" });
      expect(seen.sort()).toEqual(["a:running", "b:running"]);
    });
  });

  it("isolates a failing observer from the sender and from other observers", async () => {
    await withRoot(async (root) => {
      const seen: string[] = [];
      await mountPlugin(root, "custom.t.bad", (ctx) => { onNotification(ctx, "agent/error", () => { throw new Error("observer bug"); }); });
      await mountPlugin(root, "custom.t.async-bad", (ctx) => { onNotification(ctx, "agent/error", async () => { throw new Error("async observer bug"); }); });
      await mountPlugin(root, "custom.t.good", (ctx) => { onNotification(ctx, "agent/error", payload => { seen.push(String(payload.message)); }); });
      expect(() => notify(root.context, "agent/error", { message: "m" })).not.toThrow();
      await new Promise(resolve => setTimeout(resolve, 0));
      expect(seen).toEqual(["m"]);
    });
  });

  it("stops observing when the returned function is called", async () => {
    await withRoot(async (root) => {
      const seen: unknown[] = [];
      let off = (): void => {};
      await mountPlugin(root, "custom.t.off", (ctx) => { off = onNotification(ctx, "llm/chunk", payload => { seen.push(payload); }); });
      notify(root.context, "llm/chunk", { n: 1 });
      off();
      notify(root.context, "llm/chunk", { n: 2 });
      expect(seen).toEqual([{ n: 1 }]);
    });
  });
});

describe("context source", () => {
  function request(turnId: string): Context {
    return { request: { sessionId: "s", turnId, requestId: "r", routeId: "route", model: "m", options: {} } } as unknown as Context;
  }

  it("registers a source that supplements the request, for the roles it names", async () => {
    await withRoot(async (root) => {
      await mountPlugin(root, "custom.t.notes", (ctx) => {
        provideContextSource(ctx, {
          kind: "custom-notes",
          owner: "custom.t.notes",
          roles: ["main"],
          supplement: (context) => context.request.turnId === "t1" ? "Remember: be brief." : undefined,
        });
      }, { inject: ["context.assembly"] });
      const assembly = getService(root.context, CONTEXT_ASSEMBLY_SERVICE)!;
      expect(assembly.kinds("main")).toContain("custom-notes");
      expect(assembly.kinds("subagent")).not.toContain("custom-notes");
      expect(getService(root.context, defineService("context.source.custom-notes"))).toBeDefined();
    });
  });

  it("writes one supplement per request and nothing when the callback returns undefined", async () => {
    await withRoot(async (root) => {
      await mountPlugin(root, "custom.t.notes2", (ctx) => {
        provideContextSource(ctx, { kind: "custom-notes2", owner: "custom.t.notes2", order: 5, supplement: (context) => context.request.turnId === "t1" ? "Remember: be brief." : undefined });
      }, { inject: ["context.assembly"] });
      const factory = getService<{ create(options: never): { id: string; owner: string; order: number; criticality: string; fields: string[]; get(context: Context, write: (content: unknown) => void): void } }>(root.context, defineService("context.source.custom-notes2"))!;
      const source = factory.create({} as never);
      expect(source).toMatchObject({ id: "custom-notes2", owner: "custom.t.notes2", order: 5, criticality: "optional", fields: ["supplements"] });
      const written: unknown[] = [];
      source.get(request("t1"), content => written.push(content));
      source.get(request("t2"), content => written.push(content));
      expect(written).toEqual([{ supplements: [{ id: "custom-notes2", owner: "custom.t.notes2", text: "Remember: be brief.", sourceEventSeq: -1, afterEventSeq: -1 }] }]);
    });
  });

  it("removes the source when the plugin goes away", async () => {
    const root = await createCordisRoot();
    applyAssembly(root.context);
    await mountPlugin(root, "custom.t.notes3", (ctx) => {
      provideContextSource(ctx, { kind: "custom-notes3", owner: "custom.t.notes3", supplement: () => "x" });
    }, { inject: ["context.assembly"] });
    const assembly = getService(root.context, CONTEXT_ASSEMBLY_SERVICE)!;
    expect(assembly.kinds()).toContain("custom-notes3");
    await root.dispose();
    expect(assembly.kinds()).not.toContain("custom-notes3");
  });

  it("reports a duplicate kind", async () => {
    await withRoot(async (root) => {
      await mountPlugin(root, "custom.t.dup1", (ctx) => {
        provideContextSource(ctx, { kind: "same", owner: "o", supplement: () => undefined });
        expect(() => provideContextSource(ctx, { kind: "same", owner: "o", supplement: () => undefined })).toThrow(/Duplicate context source same/);
      }, { inject: ["context.assembly"] });
    });
  });
});

describe("services", () => {
  type Greeter = { greet(name: string): string };
  const GREETER = defineService<Greeter>("custom.t.greeter");

  it("lets one plugin provide a service that another reads with the same key", async () => {
    await withRoot(async (root) => {
      await mountPlugin(root, "custom.t.provider", (ctx) => { provideService(ctx, GREETER, { greet: name => `hello ${name}` }); }, {});
      let greeting = "";
      await mountPlugin(root, "custom.t.consumer", (ctx) => { greeting = requireService(ctx, GREETER, "consumer").greet("world"); }, { inject: ["custom.t.greeter"] });
      expect(greeting).toBe("hello world");
      expect(GREETER.id).toBe("custom.t.greeter");
    });
  });

  it("returns undefined for a missing optional service and names the consumer for a missing required one", async () => {
    await withRoot(async (root) => {
      expect(getService(root.context, GREETER)).toBeUndefined();
      expect(() => requireService(root.context, GREETER, "consumer")).toThrow("consumer requires custom.t.greeter.");
    });
  });
});
