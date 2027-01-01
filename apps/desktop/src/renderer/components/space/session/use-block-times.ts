import { useCallback, useMemo, useRef } from "react";
import type { MessageBlock, SessionRecord } from "@actspace/shared";
import type { LiveRunView } from "../../../session/live-runs/live-run-store";

const keyOf = (message: MessageBlock): string => message.renderKey ?? message.id;

/**
 * 每个消息块真实发生的时间。正在跑的那一轮，live 块每一帧的 `createdAt` 都是「现在」：
 * 已经落盘的用落盘时间，还没落盘的记下第一次看见时的时间，消息才能按时间穿插。
 */
export function useBlockTimes(sessionRecord: SessionRecord | null, live: LiveRunView): (message: MessageBlock) => string {
  const runId = live.isStreaming ? live.runId : null;
  const seen = useRef(new Map<string, string>());
  const durableBlocks = sessionRecord?.messageBlocks;
  // 只从末尾往前扫这一次运行的块。
  const durable = useMemo(() => {
    const times = new Map<string, string>();
    if (runId && durableBlocks) {
      for (let index = durableBlocks.length - 1; index >= 0 && durableBlocks[index]?.runId === runId; index -= 1) {
        const block = durableBlocks[index] as MessageBlock;
        times.set(keyOf(block), block.createdAt);
      }
    }
    return times;
  }, [runId, durableBlocks]);

  return useCallback((message: MessageBlock): string => {
    if (!runId || message.runId !== runId) return message.createdAt;
    const key = keyOf(message);
    const known = durable.get(key) ?? seen.current.get(key);
    if (known !== undefined) return known;
    seen.current.set(key, message.createdAt);
    return message.createdAt;
  }, [runId, durable]);
}
