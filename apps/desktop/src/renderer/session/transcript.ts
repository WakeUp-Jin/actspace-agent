import { createMessageBlocks, type MessageBlock, type SessionEvent } from "@actspace/shared";

// 会话视图的消息序列 = durable 块 + live 块 + 本地块（14 S5）。
// durable 与 live 的归属按块上的 runId 判断（T11–T13），不再解析 id / renderKey 字符串。

export type DurableTranscript = {
  /** cell 投影出的块（`SessionRecord.messageBlocks`）；为空时退回用 events 现算。 */
  readonly blocks: readonly MessageBlock[] | undefined;
  readonly events: readonly SessionEvent[];
  /** 恢复运行时，投影里的 user:序号 与实时 steer:任务号 通过原始 user/message 的 seq 对齐。 */
  readonly journal?: readonly import("@actspace/shared/runtime-v2").SessionEventEnvelopeV1[];
};

export function userMessageIdAt(journal: NonNullable<DurableTranscript["journal"]>, seq: number, runId: string): string | undefined {
  // 窗口可能有缺口。对已落盘用户块按序号二分，不重新遍历会话。
  let left = 0;
  let right = journal.length - 1;
  while (left <= right) {
    const mid = (left + right) >>> 1;
    const event = journal[mid];
    if (event.seq < seq) left = mid + 1;
    else if (event.seq > seq) right = mid - 1;
    else {
      const data = event.data;
      if (event.type === "user/message" && data && typeof data === "object" && "agentRunId" in data &&
          data.agentRunId === runId && typeof data.messageId === "string") return data.messageId;
      return undefined;
    }
  }
  return undefined;
}

export type LiveTranscript = {
  readonly blocks: readonly MessageBlock[];
  /** 当前会话正在显示的 run。 */
  readonly runId: string | null;
  /**
   * 渲染进程重载后重新挂上的 run：durable 里已有的内容要保留，live 只有实时底稿起的未定稿正文
   * 和重新收到的工具块（见 mergeTranscript 的去重）。
   */
  readonly recovered: boolean;
};

export type LocalTranscript = {
  /** 压缩失败没有 durable 事件，运行结束后按会话保留分隔线。 */
  readonly compactionFailure: MessageBlock | undefined;
  readonly isStreaming: boolean;
  /** 编辑提问重发进行中：从这个 durable 序号起的内容已被这次重发替换，不再显示。 */
  readonly rewindFromSeq?: number;
};

/** 回退进行中：durable 序列到被编辑的提问为止（块按日志顺序排列）。 */
function beforeRewind(blocks: MessageBlock[], fromSeq: number | undefined): MessageBlock[] {
  if (fromSeq === undefined) return blocks;
  const index = blocks.findIndex((block) => block.sourceSeq !== undefined && block.sourceSeq >= fromSeq);
  return index < 0 ? blocks : blocks.slice(0, index);
}

// live 块里除了这些，都是工具块（toolEntryToBlock 产出）。todo 块虽由 toolEntryToBlock 产出，但旧实现
// 只认 id 含 `:tool:` 的块，todo 的 id 是 `turn:<run>:todo`，恢复时不隐藏 durable 的 todo；保持一致。
const NON_TOOL_KINDS: ReadonlySet<MessageBlock["kind"]> = new Set(["user", "assistant", "thinking", "status", "error", "context_compaction", "workspace_preparation", "todo", "background_notice"]);

/**
 * durable 部分：正在流式输出的 run 由 live 块显示，durable 里同一 run 的块先隐藏，run 完成后
 * 再由 durable 接手（同一 renderKey 复用 DOM）。恢复的 run 只隐藏 live 里已有的工具块。
 */
export function durableTranscript(durable: DurableTranscript, live: LiveTranscript): MessageBlock[] {
  const streamingRunId = live.blocks.length > 0 && !live.recovered ? live.runId : null;
  const fromRecord = durable.blocks as MessageBlock[] | undefined;
  if (fromRecord && fromRecord.length > 0) {
    if (live.recovered) {
      const liveToolKeys = new Set(live.blocks.filter((block) => !NON_TOOL_KINDS.has(block.kind)).map((block) => block.id));
      return fromRecord.filter((block) => !liveToolKeys.has(block.renderKey ?? block.id));
    }
    if (!streamingRunId) return fromRecord;
    // live 的用户块没有正文（比如服务调用的信、还没读到原文）时，保留这一轮已落盘的用户块，别让提问整段消失。
    const keepUser = !liveHasUserBody(live, streamingRunId);
    return fromRecord.filter((block) => block.runId !== streamingRunId || (keepUser && block.kind === "user"));
  }
  const visibleEvents = streamingRunId ? durable.events.filter((event) => event.agentRunId !== streamingRunId) : durable.events;
  return createMessageBlocks(visibleEvents as SessionEvent[]);
}

/** 当前流式这一轮的 live 用户块是否带着正文。 */
function liveHasUserBody(live: LiveTranscript, runId: string): boolean {
  return live.blocks.some((block) => block.kind === "user" && block.runId === runId && block.content.trim().length > 0);
}

/** 合并后的完整序列：durable 在前，live 接在后面，最后是本地块。 */
export function mergeTranscript(durable: DurableTranscript, live: LiveTranscript, local: LocalTranscript): MessageBlock[] {
  const persisted = beforeRewind(durableTranscript(durable, live), local.rewindFromSeq);
  // 恢复时 durable 的 user 消息和任务快照生成的占位 user 块可能同时存在：按身份去重，保留 durable 的（带元数据）。
  const durableUserKeys = new Set<string>();
  const durableUserRuns = new Set<string>();
  for (const block of persisted) {
    if (block.kind !== "user") continue;
    durableUserKeys.add(block.renderKey ?? block.id);
    if (block.runId) durableUserRuns.add(block.runId);
    if (live.recovered && durable.journal && block.runId && block.runId === live.runId && block.sourceSeq !== undefined) {
      const messageId = userMessageIdAt(durable.journal, block.sourceSeq, block.runId);
      if (messageId) durableUserKeys.add(`turn:${block.runId}:steer:${messageId}`);
    }
  }
  // 空的占位块不重复显示；只发附件或批注不是空消息。
  const visibleLive = live.blocks.filter((block) => block.kind !== "user"
    || (!durableUserKeys.has(block.renderKey ?? block.id) && !(block.content.trim().length === 0 && !block.attachments?.length &&
      !block.responseAnnotations?.length && !block.fileReferences?.length && block.runId && durableUserRuns.has(block.runId))));
  const withLive = live.recovered && visibleLive.length > 0
    ? recoveredLiveBlocks(persisted, visibleLive, live.runId)
    : visibleLive.length === 0 ? persisted : [...persisted, ...visibleLive];
  return local.compactionFailure && !local.isStreaming ? [...withLive, local.compactionFailure] : withLive;
}

const isText = (block: MessageBlock): block is Extract<MessageBlock, { kind: "assistant" | "thinking" }> => block.kind === "assistant" || block.kind === "thinking";

/**
 * 恢复的 run 里 durable 显示全部已定稿内容，live 的正文从实时底稿开始。规则与 Web 端一致（apps/web 的 transcript-model）：
 * - 正文 / 思考：消息定稿后 durable 里出现同一 run、同样内容的块，live 的这一块不再显示；
 * - live 块的序号从底稿重新数，会与 durable 同一 run 的 renderKey 撞上，撞上的换一个 key。
 * 返回完整合并序列；两个入参均只读，思考计时只装饰函数内的副本。
 */
function recoveredLiveBlocks(persisted: readonly MessageBlock[], live: readonly MessageBlock[], runId: string | null): MessageBlock[] {
  const settled = new Map<string, number>();
  for (const [index, block] of persisted.entries()) {
    if (isText(block) && (!runId || block.runId === runId)) settled.set(`${block.kind}:${block.content.trim()}`, index);
  }
  const keys = new Set(persisted.map((block) => block.renderKey ?? block.id));
  const merged: MessageBlock[] = [...persisted];
  for (const block of live) {
    if (isText(block)) {
      const settledIndex = settled.get(`${block.kind}:${block.content.trim()}`);
      if (settledIndex !== undefined) {
        const durable = persisted[settledIndex]!;
        if (durable.kind === "thinking" && block.kind === "thinking" && block.status === "completed" && block.durationMs !== undefined) {
          // 只装饰本轮内已经测到的计时；不改 durable 事实，也不为冷启动 / 历史思考补算耗时。
          merged[settledIndex] = { ...durable, status: "completed", startedAtMs: block.startedAtMs, durationMs: block.durationMs };
        }
        continue;
      }
    }
    const key = block.renderKey ?? block.id;
    merged.push(isText(block) && keys.has(key) ? { ...block, id: `${block.id}:live`, ...(block.renderKey ? { renderKey: `${block.renderKey}:live` } : {}) } : block);
  }
  return merged;
}
