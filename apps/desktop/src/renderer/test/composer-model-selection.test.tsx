import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { ClientSessionStore } from "@actspace/client/sessions";
import type { UsableModelView } from "@actspace/shared";
import type { SessionModelSelection } from "@actspace/shared/runtime-v2";
import { useComposerModel, type ComposerModelSource } from "../components/composer/use-composer-model";
import { SessionProjectionProvider } from "../session";
import { projectionFixture } from "./projection-fixture";
import { setupBridge } from "./helpers/bridge";

// V1-05 §1、§4.1：会话保存的选择优先，打开、刷新、重开只读不写；只有用户的操作才改会话的选择。
const model = (key: string, efforts: string[]) => ({
  key, label: key, provider: "anthropic", apiModel: key, connectionId: "c", thinkingDefault: true, contextWindow: null,
  capabilities: { thinkingToggle: true, reasoningEfforts: efforts, reasoningDefaultEffort: "high", reasoningMandatory: false },
}) as unknown as UsableModelView;
const MODELS = [model("kimi:one", ["low", "high"]), model("kimi:two", ["low", "high"])];
const LOW: SessionModelSelection = { connectionId: "c", model: "kimi:two", thinkingEnabled: true, reasoningEffort: "low" };

function storeWith(sessions: Record<string, SessionModelSelection | null | undefined>) {
  const store = new ClientSessionStore();
  for (const [id, selection] of Object.entries(sessions)) {
    const base = projectionFixture(id);
    store.applyEnvelope({ ...base, snapshot: { ...base.snapshot, ...(selection === undefined ? {} : { modelSelection: selection }) } });
  }
  return store;
}

function setup(store: ClientSessionStore, initialSession: string | null, extra: Partial<ComposerModelSource> = {}) {
  const command = vi.fn(async () => ({ snapshot: { sessionId: "s", revision: 1, paused: false, queue: [], tasks: [], runs: [] } }));
  setupBridge({ "tasks.command": command });
  const wrapper = ({ children }: { children: ReactNode }) => <SessionProjectionProvider sessionId={initialSession} store={store}>{children}</SessionProjectionProvider>;
  const hook = renderHook((props: Partial<ComposerModelSource>) => useComposerModel({
    target: { kind: "local" }, sessionId: initialSession, models: MODELS, defaultModelId: "kimi:one", remoteReady: true, selectedSkills: [], ...extra, ...props,
  }), { wrapper, initialProps: {} as Partial<ComposerModelSource> });
  return { command, ...hook };
}
const flush = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });

afterEach(cleanup);

describe("useComposerModel saved selection", () => {
  it("restores an explicit speed independently of effort and clears it when following the model", async () => {
    const models = [MODELS[0], { ...MODELS[1], capabilities: { ...MODELS[1].capabilities, defaultSpeed: "fast" as const } }];
    const { result, command } = setup(storeWith({ s: { ...LOW, speed: "default" } }), "s", { models });
    expect(result.current.pickerOptions!.find("kimi:two")?.defaultSpeed).toBe("fast");
    expect(result.current.pickerOptions!.values["kimi:two"]?.speed).toBe("default");
    expect(command).not.toHaveBeenCalled();
    act(() => result.current.pickerOptions!.onChange("kimi:two", previous => ({ ...previous, speed: "fast" })));
    await flush();
    expect(command).toHaveBeenLastCalledWith(expect.objectContaining({ configuration: expect.objectContaining({ speed: "fast", reasoningEffort: "low" }) }));
    act(() => result.current.pickerOptions!.onChange("kimi:two", previous => ({ ...previous, speed: undefined })));
    await flush();
    expect(command).toHaveBeenLastCalledWith({ sessionId: "s", op: "configure", configuration: { model: "kimi:two", thinkingEnabled: true, reasoningEffort: "low", selectedSkillIds: [] } });
    act(() => result.current.selectModel("kimi:one"));
    expect(result.current.runtimeOptions.speed).toBeUndefined();
    expect(result.current.pickerOptions!.find("kimi:one")?.defaultSpeed).toBeUndefined();
  });

  it("keeps an explicit speed equal to the default and isolates prompt editor changes until submit", async () => {
    const models = [MODELS[0], { ...MODELS[1], capabilities: { ...MODELS[1].capabilities, defaultSpeed: "fast" as const } }];
    const store = storeWith({ s: { ...LOW, speed: "fast" } });
    const main = setup(store, "s", { models });
    const editor = setup(store, "s", { models, configure: false });
    expect(editor.result.current.runtimeOptions.speed).toBe("fast");
    act(() => editor.result.current.pickerOptions!.onChange("kimi:two", previous => ({ ...previous, speed: "default" })));
    await flush();
    expect(editor.result.current.runtimeOptions.speed).toBe("default");
    expect(editor.command).not.toHaveBeenCalled();
    editor.unmount();
    expect(main.result.current.runtimeOptions.speed).toBe("fast");
    expect(main.command).not.toHaveBeenCalled();
  });

  it("does not configure the active session when editing another model's Fast switch", async () => {
    const models = MODELS.map(item => ({ ...item, capabilities: { ...item.capabilities, defaultSpeed: "default" as const } }));
    const { result, command } = setup(storeWith({ s: LOW }), "s", { models });
    act(() => result.current.pickerOptions!.onChange("kimi:one", previous => ({ ...previous, speed: "fast" })));
    await flush();
    expect(command).not.toHaveBeenCalled();
    expect(result.current.runtimeOptions.speed).toBeUndefined();
    act(() => result.current.selectModel("kimi:one"));
    await flush();
    expect(command).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ configuration: expect.objectContaining({ model: "kimi:one", speed: "fast" }) }));
  });

  it("shows the saved model and thinking effort and writes nothing on open or refresh", async () => {
    const store = storeWith({ s: LOW });
    const first = setup(store, "s");
    await flush();
    expect(first.result.current.selectedModelId).toBe("kimi:two");
    expect(first.result.current.runtimeOptions).toEqual({ thinkingEnabled: true, reasoningEffort: "low" });
    first.unmount();
    expect(first.command).not.toHaveBeenCalled();
    const reopened = setup(store, "s");
    await flush();
    expect(reopened.result.current.selectedModelId).toBe("kimi:two");
    expect(reopened.result.current.runtimeOptions.reasoningEffort).toBe("low");
    expect(reopened.command).not.toHaveBeenCalled();
  });

  it("shows the thinking switch off as saved, not the model default", async () => {
    const { result, command } = setup(storeWith({ s: { ...LOW, thinkingEnabled: false, reasoningEffort: undefined } }), "s");
    await flush();
    expect(result.current.runtimeOptions).toEqual({ thinkingEnabled: false });
    expect(command).not.toHaveBeenCalled();
  });

  it("follows the default without writing when the Session has no saved selection, including after the default arrives late", async () => {
    const { result, command, rerender } = setup(storeWith({ s: null }), "s", { defaultModelId: undefined });
    await flush();
    rerender({ defaultModelId: "kimi:two" });
    await flush();
    expect(result.current.selectedModelId).toBe("kimi:two");
    expect(result.current.runtimeOptions.reasoningEffort).toBe("high");
    expect(command).not.toHaveBeenCalled();
  });

  it("keeps the saved effort when only skills change, and sends no model fields", async () => {
    const { result, command, rerender } = setup(storeWith({ s: LOW }), "s");
    await flush();
    rerender({ selectedSkills: ["a"] });
    await flush();
    expect(command).toHaveBeenCalledTimes(1);
    expect(command).toHaveBeenCalledWith({ sessionId: "s", op: "configure", configuration: { selectedSkillIds: ["a"] } });
    expect(result.current.runtimeOptions.reasoningEffort).toBe("low");
  });

  it("writes the choice only after the user picks, starting from the saved options", async () => {
    const { result, command } = setup(storeWith({ s: LOW }), "s");
    await flush();
    act(() => result.current.pickerOptions!.onChange("kimi:two", (current) => ({ ...current, reasoningEffort: "high" })));
    await flush();
    expect(command).toHaveBeenCalledTimes(1);
    expect(command).toHaveBeenCalledWith({ sessionId: "s", op: "configure", configuration: { model: "kimi:two", thinkingEnabled: true, reasoningEffort: "high", selectedSkillIds: [] } });
    act(() => result.current.selectModel("kimi:one"));
    await flush();
    expect(command).toHaveBeenLastCalledWith({ sessionId: "s", op: "configure", configuration: { model: "kimi:one", thinkingEnabled: true, reasoningEffort: "high", selectedSkillIds: [] } });
  });

  it("does not carry one Session's pick into another", async () => {
    const store = storeWith({ a: { ...LOW, model: "kimi:one" }, b: null });
    const { result, command, rerender } = setup(store, "a");
    await flush();
    act(() => result.current.selectModel("kimi:two"));
    await flush();
    expect(result.current.selectedModelId).toBe("kimi:two");
    command.mockClear();
    rerender({ sessionId: "b" });
    await flush();
    expect(result.current.selectedModelId).toBe("kimi:one");
    expect(result.current.runtimeOptions.reasoningEffort).toBe("high");
    expect(command).not.toHaveBeenCalled();
    rerender({ sessionId: "a" });
    await flush();
    expect(result.current.selectedModelId).toBe("kimi:one");
    expect(result.current.runtimeOptions.reasoningEffort).toBe("low");
    expect(command).not.toHaveBeenCalled();
  });
});
