import { describe, expect, it, vi } from "vitest";
import { ClientSessionStore } from "@actspace/client/sessions";
import { createDesktopSessionBridge } from "../session/desktop-session-bridge";

function bridgeFixture() {
  const setObservedSessions = vi.fn();
  const store = new ClientSessionStore();
  const bridge = createDesktopSessionBridge({
    getSessionProjectionSnapshot: () => new Promise<never>(() => undefined),
    onSessionLiveEvent: () => () => undefined,
    setObservedSessions,
  }, store, { retryDelaysMs: [] });
  return { bridge, store, setObservedSessions };
}

describe("observed Session report", () => {
  it("retains running sessions across selection changes and releases them without opening their history", () => {
    const { bridge, store, setObservedSessions } = bridgeFixture();
    bridge.start();
    store.select("first");
    bridge.setRunningSessions(["first"]);
    store.select("other");
    expect(setObservedSessions).toHaveBeenLastCalledWith({ observed: ["first", "other"], streaming: ["other"] });
    const unwatch = bridge.watch("third");
    const calls = setObservedSessions.mock.calls.length;
    bridge.setRunningSessions(["third", "first"]);
    unwatch();
    store.beginRequest("other");
    expect(setObservedSessions).toHaveBeenCalledTimes(calls + 1);
    expect(setObservedSessions).toHaveBeenLastCalledWith({ observed: ["first", "other", "third"], streaming: ["other"] });
    bridge.setRunningSessions([]);
    expect(setObservedSessions).toHaveBeenLastCalledWith({ observed: ["other"], streaming: ["other"] });
    bridge.dispose();
  });

  it("reports the selected and watched Sessions as one replaced set, only when it changes", () => {
    const { bridge, store, setObservedSessions } = bridgeFixture();
    bridge.start();
    expect(setObservedSessions).toHaveBeenLastCalledWith({ observed: [], streaming: [] });
    store.select("b");
    expect(setObservedSessions).toHaveBeenLastCalledWith({ observed: ["b"], streaming: ["b"] });
    const stopA = bridge.watch("a");
    expect(setObservedSessions).toHaveBeenLastCalledWith({ observed: ["a", "b"], streaming: ["a", "b"] });
    const calls = setObservedSessions.mock.calls.length;
    // 同一选中会话的 cell 变化不重复上报。
    store.beginRequest("b");
    const stopAgain = bridge.watch("a");
    expect(setObservedSessions).toHaveBeenCalledTimes(calls);
    stopAgain();
    expect(setObservedSessions).toHaveBeenCalledTimes(calls);
    stopA();
    expect(setObservedSessions).toHaveBeenLastCalledWith({ observed: ["b"], streaming: ["b"] });
    bridge.dispose();
  });

  it("does not report on dispose, and a restarted bridge reports its set again", () => {
    const { bridge, store, setObservedSessions } = bridgeFixture();
    bridge.start();
    store.select("x");
    const calls = setObservedSessions.mock.calls.length;
    bridge.dispose();
    expect(setObservedSessions).toHaveBeenCalledTimes(calls);
    store.select("y");
    expect(setObservedSessions).toHaveBeenCalledTimes(calls);
    bridge.start();
    expect(setObservedSessions).toHaveBeenLastCalledWith({ observed: ["y"], streaming: ["y"] });
    bridge.dispose();
  });

  it("streams visible panes only and pauses a hidden window without dropping status", () => {
    const { bridge, store, setObservedSessions } = bridgeFixture();
    bridge.start();
    store.select("chat");
    bridge.setVisibility(true, false);
    bridge.watch("member");
    bridge.watch("side");
    bridge.setRunningSessions(["background"]);
    const observed = ["background", "chat", "member", "side"];
    expect(setObservedSessions).toHaveBeenLastCalledWith({ observed, streaming: ["member", "side"] });
    bridge.setVisibility(false, false);
    expect(setObservedSessions).toHaveBeenLastCalledWith({ observed, streaming: [] });
    bridge.setVisibility(true, true);
    expect(setObservedSessions).toHaveBeenLastCalledWith({ observed, streaming: ["chat", "member", "side"] });
    bridge.dispose();
  });

  it("works without a reporter (web and tests)", () => {
    const store = new ClientSessionStore();
    const bridge = createDesktopSessionBridge({ getSessionProjectionSnapshot: () => new Promise<never>(() => undefined), onSessionLiveEvent: () => () => undefined }, store);
    bridge.start();
    expect(() => { store.select("a"); bridge.watch("b")(); }).not.toThrow();
    bridge.dispose();
  });
});
