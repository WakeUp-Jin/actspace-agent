import { randomUUID } from "node:crypto";
import type { RuntimeJsonValue } from "@actspace/shared/runtime-v2";
import { runEngineTurn } from "./turn.js";
import type { EngineTurnInput, EngineTurnResult } from "./types.js";

export type EngineChildLoopOptions = Omit<EngineTurnInput, "agentRunId" | "messageId" | "content" | "wake" | "signal" | "prompt" | "entrance" | "supplements"> & {
  /** 外面的停止信号（父会话的）；停了就中断引擎。 */
  readonly signal?: AbortSignal;
};

export type EngineChildLoop = {
  runTurn(input: { readonly content: RuntimeJsonValue; readonly messageId?: string; readonly agentRunId?: string; readonly wake?: boolean }): Promise<EngineTurnResult>;
  abort(reason?: string): boolean;
  waitForIdle(): Promise<void>;
  quiesce(): void;
};

/**
 * 插件形式（`agent_claude_code`、`agent_codex`）的子会话：包成子智能体管理器要的四个方法。
 * 过程按和名册里的引擎 Agent 同一份写法写进子会话；不给 Space 内容，没有口令，不能续聊。
 */
export function createEngineChildLoop(options: EngineChildLoopOptions): EngineChildLoop {
  let active: AbortController | undefined;
  let idle: Promise<void> | undefined;
  let accepting = true;
  return {
    async runTurn(input) {
      if (!accepting) throw new Error("Engine child loop is quiescing.");
      if (active !== undefined) throw new Error("This Session already has an active turn.");
      const controller = new AbortController();
      active = controller;
      const forward = () => controller.abort(options.signal?.reason);
      if (options.signal?.aborted) forward(); else options.signal?.addEventListener("abort", forward, { once: true });
      let done!: () => void;
      idle = new Promise<void>((resolve) => { done = resolve; });
      try {
        return await runEngineTurn({ ...options, agentRunId: input.agentRunId ?? randomUUID(), messageId: input.messageId ?? randomUUID(), content: input.content, wake: input.wake === true, signal: controller.signal });
      } finally {
        options.signal?.removeEventListener("abort", forward);
        active = undefined;
        done();
      }
    },
    abort(reason = "host-abort") {
      if (active === undefined) return false;
      active.abort(reason);
      return true;
    },
    async waitForIdle() { await idle; },
    quiesce() {
      accepting = false;
      active?.abort("runtime-shutdown");
    },
  };
}
