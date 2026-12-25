import type { ComposerSendOptions } from "../components/Composer";
import { readCoordinatorSubmissions, readPendingSubmission, saveCoordinatorSubmissions } from "./pending-submission";
import { CoordinatorFailure, type CoordinatorTicket } from "./session-gateway";
import type { SessionLocalStore } from "./session-local-store";

export type CoordinatorSubmission = {
  ticket: CoordinatorTicket;
  text: string;
  options: ComposerSendOptions;
  status: "waiting" | "sending" | "failed" | "unknown";
  error?: string;
};
export type SendCoordinator = (sessionId: string, item: CoordinatorSubmission) => Promise<void>;

// 保存前已经去掉临时预览。存储不可用时仍可在当前窗口重试或取回。
function replace(store: SessionLocalStore, id: string, items: readonly CoordinatorSubmission[]) {
  const saved = saveCoordinatorSubmissions(id, items);
  store.update(id, state => ({ ...state, coordinatorSubmissions: items, coordinatorSaveFailed: !saved }));
}

export function recoverCoordinator(store: SessionLocalStore, id: string) {
  if (store.get(id).coordinatorSubmissions) return;
  const items = readCoordinatorSubmissions(id);
  const pending = readPendingSubmission(id);
  if (pending && !items.length) {
    const { text, attachments, fileReferences, responseAnnotations } = pending.draft;
    items.push({ ticket: { id: pending.id }, text, status: "sending",
      options: { mode: "agent", selectedSkills: [], attachments, fileReferences, responseAnnotations } });
  }
  const head = items[0];
  if (!head) return;
  if (head.status === "sending") {
    head.status = "unknown";
    head.ticket = { ...head.ticket, verify: true, agentRunId: pending?.id === head.ticket.id ? pending.agentRunId : head.ticket.agentRunId };
  }
  store.update(id, state => ({ ...state, coordinatorSubmissions: items }));
}

// 只有队首可进入 configure / 附件准备 / submit。切走 Space 不影响处理，不能让旧回执改写新队首。
async function drain(store: SessionLocalStore, id: string, send: SendCoordinator) {
  const current = () => store.get(id).coordinatorSubmissions ?? [];
  while (current()[0]?.status === "waiting") {
    const sending: CoordinatorSubmission = { ...current()[0], status: "sending" };
    replace(store, id, [sending, ...current().slice(1)]);
    try {
      await send(id, sending);
    } catch (error) {
      if (current()[0] !== sending) return;
      const uncertain = error instanceof CoordinatorFailure && error.uncertain;
      const ticket = uncertain ? { ...sending.ticket, verify: true, agentRunId: error.agentRunId } : { id: crypto.randomUUID() };
      replace(store, id, [{ ...sending, ticket, status: uncertain ? "unknown" : "failed",
        error: uncertain ? "提交尚未确认" : error instanceof Error ? error.message : "发送失败" }, ...current().slice(1)]);
      return;
    }
    if (current()[0] !== sending) return;
    replace(store, id, current().slice(1));
  }
}

export function enqueueCoordinator(store: SessionLocalStore, id: string, send: SendCoordinator, text: string, options: ComposerSendOptions) {
  recoverCoordinator(store, id);
  const items = store.get(id).coordinatorSubmissions ?? [];
  const attachments = options.attachments?.map(({ previewUrl: _preview, ...attachment }) => attachment);
  replace(store, id, [...items, { text, options: { ...options, attachments }, status: "waiting", ticket: { id: crypto.randomUUID() } }]);
  if (!items.length) void drain(store, id, send);
}

export function resumeCoordinator(store: SessionLocalStore, id: string, send: SendCoordinator, item: CoordinatorSubmission) {
  const items = store.get(id).coordinatorSubmissions;
  if (!items || items[0] !== item || item.status === "sending") return;
  replace(store, id, [{ ...item, status: "waiting", error: undefined }, ...items.slice(1)]);
  void drain(store, id, send);
}

export function removeCoordinatorItem(store: SessionLocalStore, id: string, item: CoordinatorSubmission, edit: boolean) {
  const { coordinatorSubmissions: items, composerText, attachments, annotationDraft } = store.get(id);
  if (!items?.includes(item) || item.status === "sending" || item.status === "unknown") return;
  if (edit) {
    if (composerText || attachments?.length || annotationDraft?.length) return;
    const { attachments: files, fileReferences, responseAnnotations } = item.options;
    store.update(id, state => ({ ...state, draft: { sessionId: id, id: Date.now(), text: item.text, attachments: files, fileReferences, responseAnnotations } }));
  }
  replace(store, id, items.filter(entry => entry !== item));
}
