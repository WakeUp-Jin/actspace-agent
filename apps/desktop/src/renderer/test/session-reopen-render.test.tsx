import { act, renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { RuntimeLiveEvent, SessionEventEnvelopeV1 } from "@actspace/shared/runtime-v2";
import { createDesktopSessionBridge } from "../session/desktop-session-bridge";
import { useChatSessionRecord } from "../session/session-store";
import { projectionFixture } from "./projection-fixture";

function event(seq: number): SessionEventEnvelopeV1 {
  return { recordKind: "event", seq, type: "session/title-set", eventVersion: 1, criticality: "ignorable", time: "2026-09-21T00:00:00Z", source: { ownerPluginId: "@actspace/core" }, data: { title: `title ${seq}` }, surface: null, provenance: { sourceEventSeqs: [], contentDigest: null } } as unknown as SessionEventEnvelopeV1;
}

/** A member Session the service answers with fresh objects on every read, as IPC does. */
function fixture(through: number) {
  let reads = 0;
  let emit!: (event: RuntimeLiveEvent) => void;
  const bridge = createDesktopSessionBridge({
    getSessionProjectionSnapshot: async () => {
      reads++;
      return structuredClone(projectionFixture("member", through, Array.from({ length: through + 1 }, (_, seq) => event(seq))));
    },
    onSessionLiveEvent: listener => { emit = value => listener({ event: value }); return () => {}; },
  });
  bridge.start();
  let renders = 0;
  const hook = renderHook(() => { renders++; return useChatSessionRecord(bridge.store, "member", undefined); });
  return { bridge, hook, reads: () => reads, renders: () => renders, emit: (value: RuntimeLiveEvent) => emit(value) };
}

const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });

describe("reopening a Session tab", () => {
  it("does not build the conversation again when the read brings nothing new", async () => {
    const { bridge, hook, reads, renders } = fixture(40);
    let close = bridge.watch("member");
    await settle();
    const record = hook.result.current.sessionRecord;
    const rendered = renders();
    expect(record).not.toBeNull();
    for (let round = 0; round < 5; round++) {
      close();
      close = bridge.watch("member");
      await settle();
    }
    // 每次打开仍然读一次（没订阅的这段时间可能错过事件），读回来内容没变就不换对象。
    expect(reads()).toBe(6);
    expect(hook.result.current.sessionRecord).toBe(record);
    expect(renders()).toBe(rendered);
    close();
    bridge.dispose();
  });

  it("uses the conversation built before the tab was closed", async () => {
    const { bridge, hook } = fixture(40);
    const close = bridge.watch("member");
    await settle();
    const record = hook.result.current.sessionRecord;
    hook.unmount();
    close();
    // 标签关掉又打开：组件是新的，会话的 cell 还在。
    const reopened = renderHook(() => useChatSessionRecord(bridge.store, "member", undefined));
    const closeAgain = bridge.watch("member");
    await settle();
    expect(reopened.result.current.sessionRecord).toBe(record);
    // 另一个工作区根目录是另一份投影。
    const elsewhere = renderHook(() => useChatSessionRecord(bridge.store, "member", "/elsewhere"));
    expect(elsewhere.result.current.sessionRecord).not.toBe(record);
    closeAgain();
    bridge.dispose();
  });

  it("does not build the conversation again for the read that follows a new subscription", async () => {
    const { bridge, hook, reads, emit } = fixture(40);
    const close = bridge.watch("member");
    await settle();
    const record = hook.result.current.sessionRecord;
    emit({ kind: "resync-required", schemaVersion: 1, runtimeInstanceId: "r1", liveSeq: 1, sessionId: "member", throughJournalSeq: -1, message: "session-title-updated", reason: "runtime-changed" } as RuntimeLiveEvent);
    await settle();
    expect(reads()).toBe(2);
    expect(bridge.store.get("member")).toMatchObject({ status: "ready", liveGap: false });
    expect(hook.result.current.sessionRecord).toBe(record);
    close();
    bridge.dispose();
  });
});
