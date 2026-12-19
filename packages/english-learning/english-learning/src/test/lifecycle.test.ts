import { ContextTextRegistry } from "../../../../context/context-texts/src/registry.js";
import { ContextEngine, ContextSourceRegistry } from "@actspace/context-engine";
import { describe, expect, it, vi } from "vitest";
import { createCordisRoot, emitNotification } from "@actspace/cordis-adapter";
import { AgentScope } from "@actspace/scope";
import { MAIN_AGENT_DESCRIPTOR, type AgentHandle } from "@actspace/agent";
import { RequestAssembler, PromptExtensionRegistry, contextFromCandidate } from "@actspace/prompt";
import { DEFAULT_SPEECH_SETTINGS } from "@actspace/shared";
import { EnglishLearningService } from "../service.js";
import { PROMPT_ID } from "../prompt.js";
import { manifest } from "../manifest.js";
import { apply } from "../plugin.js";
import type { SpeechHostPort } from "../host-port.js";

export function fakeHost(): SpeechHostPort {
  return { supported: true, settings: () => ({ ...DEFAULT_SPEECH_SETTINGS }), resolveCredential: () => undefined, play: vi.fn(async () => {}), stop: vi.fn(async () => {}), subscribeSettings: () => () => {} };
}

describe("English learning lifecycle and scoped prompt", () => {
  it("resumes only the chosen cold main Session and detaches it on archive", async () => {
    const root = await createCordisRoot();
    const extensions = new PromptExtensionRegistry();
    root.context.provide?.("actspace.host.prompt", { extensions });
    const resume = vi.fn(async (id: string) => ({
      header: { sessionId: id, lineage: id === "cold" ? null : { origin: id } },
      journal: { lastSeq: 13, latestEvent: () => ({ data: { archived: id === "archived" } }) },
    }));
    root.context.provide?.("session.runtime", { getOpen: () => undefined, resume });
    const service = new EnglishLearningService(root.context, fakeHost());
    try {
      await expect(service.enableSession("cold")).resolves.toMatchObject({ enabled: true, targetSessionId: "cold" });
      expect(resume).toHaveBeenCalledExactlyOnceWith("cold");
      await expect(service.enableSession("side-chat")).rejects.toThrow("主会话");
      await expect(service.enableSession("delegation")).rejects.toThrow("主会话");
      expect(service.getState().targetSessionId).toBe("cold");
      const archive = { type: "session/archived-set", seq: 14, data: { archived: true } };
      await emitNotification(root.context, "session/event", archive, { sessionId: "other" });
      expect(service.getState().enabled).toBe(true);
      await emitNotification(root.context, "session/event", archive, { sessionId: "cold" });
      await vi.waitFor(() => expect(service.getState()).toMatchObject({ enabled: false, targetSessionId: null }));
      expect(extensions.list("cold", "run", "main")).toHaveLength(0);
      await expect(service.enableSession("archived")).rejects.toThrow("已归档");
      await expect(service.enableSession("fork")).resolves.toMatchObject({ enabled: true, targetSessionId: "fork" });
    } finally { await service.dispose(); await root.dispose(); }
  });
  it("cannot restore the prompt after the requesting desktop has disconnected", async () => {
    const root = await createCordisRoot();
    const extensions = new PromptExtensionRegistry();
    root.context.provide?.("actspace.host.prompt", { extensions });
    const opening = Promise.withResolvers<unknown>();
    root.context.provide?.("session.runtime", { getOpen: () => undefined, resume: () => opening.promise });
    const service = new EnglishLearningService(root.context, fakeHost());
    try {
      const pending = service.enableSession("old");
      await service.disable();
      opening.resolve({ header: { sessionId: "old", lineage: null }, journal: { lastSeq: 10, latestEvent: () => undefined } });
      await expect(pending).resolves.toMatchObject({ enabled: false, targetSessionId: null });
      expect(extensions.list("old", "run", "main")).toHaveLength(0);
    } finally { await service.dispose(); await root.dispose(); }
  });
  it("enables an idle Session without a live Run Agent", async () => {
    const root = await createCordisRoot();
    root.context.provide?.("context.texts", new ContextTextRegistry());
    const extensions = new PromptExtensionRegistry();
    root.context.provide?.("actspace.host.prompt", { extensions });
    root.context.provide?.("agent.registry", { list: () => [] });
    root.context.provide?.("session.runtime", { getOpen: (id: string) => id === "idle" ? { header: { sessionId: id, lineage: null }, journal: { lastSeq: -1, latestEvent: () => undefined } } : undefined });
    const service = new EnglishLearningService(root.context, fakeHost());
    try {
      await expect(service.enableSession("idle")).resolves.toMatchObject({ enabled: true, targetSessionId: "idle" });
    } finally { await service.dispose(); await root.dispose(); }
  });
  it("rebinds to the reopened handle when its Session rewinds, from the new Journal end", async () => {
    const root = await createCordisRoot();
    root.context.provide?.("context.texts", new ContextTextRegistry());
    const extensions = new PromptExtensionRegistry();
    root.context.provide?.("actspace.host.prompt", { extensions });
    let current = { header: { sessionId: "s", lineage: null }, journal: { lastSeq: 40, latestEvent: () => undefined } };
    root.context.provide?.("session.runtime", { getOpen: (id: string) => id === "s" ? current : undefined });
    const service = new EnglishLearningService(root.context, fakeHost());
    try {
      await service.enableSession("s");
      const before = service.getState().revision;
      current = { header: { sessionId: "s", lineage: null }, journal: { lastSeq: 12, latestEvent: () => undefined } };
      await emitNotification(root.context, "session/event", { type: "session/rewound", seq: 12, data: {} }, { sessionId: "s" });
      await new Promise(resolve => setTimeout(resolve, 0));
      expect(service.getState()).toMatchObject({ enabled: true, targetSessionId: "s" });
      expect(service.getState().revision).toBeGreaterThan(before);
      expect(extensions.list("s", "run", "main")).toHaveLength(1);
    } finally { await service.dispose(); await root.dispose(); }
  });
  it("releases host subscriptions and playback with its owning Cordis effect", async () => {
    const root = await createCordisRoot();
    root.context.provide?.("context.texts", new ContextTextRegistry());
    const host = fakeHost();
    const unsubscribe = vi.fn();
    host.subscribeSettings = () => unsubscribe;
    const remove = vi.fn(), add = vi.fn(()=>remove);
    root.context.provide?.("actspace.host.speechSettings", host);
    root.context.provide?.("actspace.host.methods", {add,publish:vi.fn()});
    await root.mount("learning-test", ({ context }) => { apply(context!); });
    const service = root.getService<EnglishLearningService>("english-learning");
    expect(service?.getState()).toMatchObject({ enabled: false, speechStatus: "unconfigured" });
    await root.dispose();
    expect(unsubscribe).toHaveBeenCalledOnce();
    expect(add).toHaveBeenCalledTimes(6); expect(remove).toHaveBeenCalledTimes(6);
    await root.dispose();
    expect(unsubscribe).toHaveBeenCalledOnce();
  });

  it("is a real optional plugin and stays dormant without a speech service", () => {
    expect(manifest.behaviors[0].entryId).toBe("english-learning");
    expect(manifest.codecs).toEqual([]);
    const provide = vi.fn();
    apply({ get: () => undefined, provide });
    expect(provide).not.toHaveBeenCalled();
  });

  it("only injects target main requests, excludes child and sibling, and releases bindings", async () => {
    const root = await createCordisRoot();
    root.context.provide?.("context.texts", new ContextTextRegistry());
    const extensions = new PromptExtensionRegistry();
    root.context.provide?.("actspace.host.prompt", { workspaceRoot: "/fixture", extensions });
    const service = new EnglishLearningService(root.context, fakeHost());
    const a = new AgentScope("main:a"); const b = new AgentScope("main:b"); const child = a.child("child");
    const handle = (scope: AgentScope, id: string) => ({ agentId: scope.agentId, descriptor: MAIN_AGENT_DESCRIPTOR, scope, session: { header: { sessionId: id, lineage: null }, journal: { lastSeq: -1, events: [] } }, dispose: () => scope.dispose() }) as unknown as AgentHandle;
    const assembler = new RequestAssembler({ prepare: () => { throw new Error("not used"); } });
    const assemble = async (scope: AgentScope, id: string, sources = extensions.list(id, scope.identity.scopeId, "main")) => {
      const candidate = await assembler.assembleCandidate({ scope, sessionId: id, turnId: "turn", stepId: "step", surface: [], hostFacts: {}, selectedSkillIds: [] }, [], {});
      const engine = new ContextEngine({ resolve: request => contextFromCandidate(request, candidate, { entries: [], replaceGeneration: 0 }, -1), sources: new ContextSourceRegistry(), extensions: () => sources });
      const context = await engine.getContext({ sessionId: id, turnId: "turn", stepId: "step", requestId: "r", routeId: "r", model: "m", options: {} });
      const input = await engine.toLlmInput(context);
      return { renderedSystemPrompt: input.messages.filter(value => value.role === "system").map(value => value.content).join(""), contributorProvenance: context.status.plugins["actspace.context.sources"], systemSections: context.content.system.sections };
    };
    try {
      await service.enable(handle(a, "a"));
      const first = await assemble(a, "a");
      expect(first.renderedSystemPrompt).toContain(PROMPT_ID);
      expect(first.contributorProvenance).toContainEqual(expect.objectContaining({ contributorId: PROMPT_ID }));
      expect(first.systemSections.filter(section => section.id === PROMPT_ID)).toHaveLength(1);
      expect((await assemble(b, "b")).renderedSystemPrompt).not.toContain(PROMPT_ID);
      expect((await assemble(child, "child-session")).renderedSystemPrompt).not.toContain(PROMPT_ID);
      const currentA = extensions.list("a", a.identity.scopeId, "main");
      const currentB = extensions.list("b", b.identity.scopeId, "main");
      await service.enable(handle(b, "b"));
      expect((await assemble(a, "a", currentA)).renderedSystemPrompt).toContain(PROMPT_ID);
      expect((await assemble(b, "b", currentB)).renderedSystemPrompt).not.toContain(PROMPT_ID);
      expect((await assemble(a, "a")).renderedSystemPrompt).not.toContain(PROMPT_ID);
      expect((await assemble(b, "b")).renderedSystemPrompt).toContain(PROMPT_ID);
      await service.stop();
      expect(service.getState().enabled).toBe(true);
      await b.dispose();
      expect(service.getState().enabled).toBe(true);
      expect(extensions.list("b", "next-run", "main")).toHaveLength(1);
      expect(extensions.list("b", "next-run")).toHaveLength(0);
      expect(extensions.list("b", "child-run", "subagent")).toHaveLength(0);
      await service.disable();
      expect(extensions.list("b", "next-run", "main")).toHaveLength(0);
      expect((await assemble(a, "a")).renderedSystemPrompt).not.toContain(PROMPT_ID);
      await service.dispose(); await service.dispose();
      await emitNotification(root.context, "session/event", {}, { sessionId: "a" });
    } finally { await service.dispose(); await a.dispose(); await b.dispose(); await root.dispose(); }
  });
});
