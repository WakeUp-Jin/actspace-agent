import { describe, expect, it } from "vitest";
import { composerSendButtonState, type ComposerSendState } from "../components/composer/ComposerToolbar";

const idle: ComposerSendState = {
  isStreaming: false,
  isAborting: false,
  isCompacting: false,
  queueEnabled: true,
  pausedWithItems: false,
  canSend: false,
  modelAvailable: true,
  notReady: null,
  hostReachable: true,
};

describe("composerSendButtonState", () => {
  it("describes a paused queue with leftovers without implying an immediate send", () => {
    const state = composerSendButtonState({ ...idle, pausedWithItems: true, canSend: true });
    expect(state.ariaLabel).toBe("加入队列");
    expect(state.tooltip).toContain("继续发送");
    expect(state.disabled).toBe(false);
    expect(composerSendButtonState({ ...idle, canSend: true }).ariaLabel).toBe("发送消息");
  });

  it("disables stop while the abort is in flight", () => {
    const state = composerSendButtonState({ ...idle, isStreaming: true, isAborting: true });

    expect(state.showStop).toBe(true);
    expect(state.disabled).toBe(true);
  });

  it("allows stop during automatic compaction", () => {
    const state = composerSendButtonState({ ...idle, isStreaming: true, isCompacting: true });
    expect(state.disabled).toBe(false);
    expect(state.ariaLabel).toBe("停止 Agent");
  });

  it("queues instead of stopping when a running session has a draft", () => {
    const state = composerSendButtonState({ ...idle, isStreaming: true, canSend: true });

    expect(state.showStop).toBe(false);
    expect(state.ariaLabel).toBe("加入队列");
    expect(state.disabled).toBe(false);
  });
});
