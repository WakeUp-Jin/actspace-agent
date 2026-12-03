import { useRef, useState, type KeyboardEvent } from "react";
import { navigate } from "../../app/router";
import { useWide } from "../../app/use-wide";
import type { HostView } from "../../connection/hosts-store";
import { useHostsStore } from "../../connection/use-hosts";
import { createSessionWithMessage } from "../../sessions/create-session-with-message";
import { ComposerBox } from "../session/ComposerBox";

/** 列表底部的新建输入框（前端规范 §6.1）：发送即在当前服务器的默认工作区新建会话，再进入会话页。失败时草稿保留。 */
export function NewSessionBox({ host }: { readonly host: HostView }) {
  const store = useHostsStore();
  const wide = useWide();
  const [draft, setDraft] = useState("");
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const busy = useRef(false);
  const offline = host.status !== "ready";
  const blocked = offline || host.maintenance;

  const submit = async () => {
    if (busy.current || blocked || !draft.trim()) return;
    busy.current = true; setCreating(true); setError(null);
    const result = await createSessionWithMessage(store, host.hostId, draft);
    busy.current = false; setCreating(false);
    if (!result.ok) { setError(result.message); return; }
    setDraft("");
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
        onChange={value => { setDraft(value); if (error) setError(null); }}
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
