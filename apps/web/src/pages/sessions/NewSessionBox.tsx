import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { navigate } from "../../app/router";
import { useWide } from "../../app/use-wide";
import type { HostView } from "../../connection/hosts-store";
import { useHostsStore } from "../../connection/use-hosts";
import { createSessionWithMessage } from "../../sessions/create-session-with-message";
import { ComposerBox } from "../session/ComposerBox";

type Form = { draft: string; creating: boolean; error: string | null };
const empty: Form = { draft: "", creating: false, error: null };

/** 列表底部的新建输入框（前端规范 §6.1）：发送即在当前服务器的默认工作区新建会话，再进入会话页。失败时草稿保留。 */
export function NewSessionBox({ host }: { readonly host: HostView }) {
  const store = useHostsStore();
  const wide = useWide();
  // 切换服务器时列表会复用。草稿和提交状态只属于这一次配对，不落盘。
  const key = JSON.stringify([host.hostId, host.pairedAt]);
  const [forms, setForms] = useState<ReadonlyMap<string, Form>>(() => new Map());
  const { draft, creating, error } = forms.get(key) ?? empty;
  const update = (form: Form) => setForms(previous => {
    const next = new Map(previous);
    if (form.draft) next.set(key, form); else next.delete(key);
    return next;
  });
  const busy = useRef(new Set<string>());
  useEffect(() => {
    const pending = busy.current;
    return () => pending.clear();
  }, []);
  if (host.role === "hand") return null;
  const offline = host.status !== "ready";
  const blocked = offline || host.maintenance;

  const submit = async () => {
    if (busy.current.has(key) || blocked || !draft.trim()) return;
    const from = location.pathname;
    busy.current.add(key);
    update({ draft, creating: true, error: null });
    const result = await createSessionWithMessage(store, host.hostId, draft);
    if (!busy.current.delete(key)) return;
    if (!result.ok) { update({ draft, creating: false, error: result.message }); return; }
    update(empty);
    const current = store.getState();
    if (current.activeHostId !== host.hostId || location.pathname !== from) return;
    if (current.hosts.find(item => item.hostId === host.hostId)?.pairedAt !== host.pairedAt) return;
    navigate({ name: "session", hostId: host.hostId, sessionId: result.sessionId });
  };
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
    if (wide && !event.shiftKey) { event.preventDefault(); void submit(); }
  };
  const placeholder = creating ? "正在创建会话…" : offline ? "已断开，正在重连…" : host.maintenance ? "服务器维护中，暂时不能发送" : "给 Agent 一个新指令，发送即新建会话";
  return (
    <div className="new-session">
      {error ? <p role="alert" className="m-0 px-2 pb-2 text-act-sm text-danger">{error}</p> : null}
      <ComposerBox
        value={draft}
        onChange={value => update({ ...empty, draft: value })}
        onKeyDown={onKeyDown}
        placeholder={placeholder}
        ariaLabel="新指令"
        disabled={creating || offline}
        enterKeyHint={wide ? "send" : "enter"}
        footer={<span className="min-w-0 flex-1 truncate pl-1 text-act-xs text-text-faint">{host.name} · 服务器默认</span>}
        action={!blocked && !creating && draft.trim() ? "send" : "disabled"}
        onSubmit={() => void submit()}
      />
    </div>
  );
}
