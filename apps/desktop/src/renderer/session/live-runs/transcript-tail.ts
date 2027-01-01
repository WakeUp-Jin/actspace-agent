import { useSyncExternalStore } from "react";
import { hasReadableText, repeatsReport, type MessageBlock, type SessionRecord } from "@actspace/shared";
import type { LiveRunStore, LiveRunView } from "./live-run-store";

type Visibility = "settled" | "hidden" | "visible";
type TextBlock = Extract<MessageBlock, { kind: "assistant" | "thinking" }>;
export type TranscriptTail = {
  readonly store: LiveRunStore;
  readonly sessionId: string;
  readonly group: object;
  readonly message: MessageBlock;
};

/** 每份落盘记录、每个连续文字段只建一次。只有追加文字也可能改变行的显隐时，才需要额外判等。 */
function visibilityOfTail(record: SessionRecord | null, view: LiveRunView) {
  const reports: string[] = [];
  const settled = new Set<string>();
  const collectReport = (block: MessageBlock) => {
    if (block.kind === "tool" && block.space?.tool === "report_to_user" && block.space.text) reports.push(block.space.text);
  };
  if (view.recovered) {
    for (const block of record?.messageBlocks ?? []) {
      if (block.runId !== view.runId) continue;
      if (block.kind === "assistant" || block.kind === "thinking") settled.add(block.kind + ":" + block.content.trim());
      collectReport(block);
    }
  }
  view.blocks.forEach(collectReport);
  return (block: TextBlock): Visibility => {
    if (settled.size && settled.has(block.kind + ":" + block.content.trim())) return "settled";
    if (block.kind === "assistant" && (!hasReadableText(block.content)
      || (reports.length && repeatsReport(block.content, reports)))) return "hidden";
    return "visible";
  };
}

/** Space 的父组件只订阅消息结构。每次记录替换都从最新 view 重新合并，避免沿用已定稿的旧文字。 */
export function selectTranscriptStructure(record: SessionRecord | null) {
  let previous: LiveRunView | undefined;
  let visibility: ReturnType<typeof visibilityOfTail> | undefined;
  let status: Visibility | undefined;
  return (view: LiveRunView) => {
    const last = view.tailBlock;
    if (!view.tailGroup || !last
      || (view.recovered && record?.events.length && !record.messageBlocks?.length)) {
      previous = undefined;
      return view;
    }
    if (previous?.tailGroup !== view.tailGroup || !visibility) visibility = visibilityOfTail(record, view);
    const next = visibility(last);
    if (previous?.tailGroup === view.tailGroup && next === status) return previous;
    status = next;
    previous = view;
    return view;
  };
}

const never = () => () => undefined;

/** 只有正在写入的那行订阅。换段时由父组件重建条目，不能把下一条消息的文字贴到旧行上。 */
export function useTailMessage<T extends MessageBlock>(message: T, tail?: TranscriptTail): T {
  const source = tail?.message === message ? tail : undefined;
  const read = () => {
    if (!source) return undefined;
    const view = source.store.view(source.sessionId);
    return view.tailGroup === source.group ? view.tailBlock?.content : undefined;
  };
  const content = useSyncExternalStore(source?.store.subscribe ?? never, read, read);
  return content === undefined ? message : { ...message, content };
}
