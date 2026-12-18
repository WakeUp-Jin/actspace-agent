import { useEffect, useState } from "react";
import type { LocalServiceNotice } from "@actspace/shared/desktop-bridge";
import { appApi } from "../api/app";
import { eventsApi } from "../api/events";
import { Button } from "./ui/Button";

export function LocalServiceBanner() {
  const [notice, setNotice] = useState<LocalServiceNotice>(null);
  const [retryFailed, setRetryFailed] = useState(false);

  useEffect(() => {
    let initial = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    function update(next: LocalServiceNotice) {
      initial = false;
      clearTimeout(timer);
      setRetryFailed(false);
      if (next === "reconnecting") {
        // Ignore brief interruptions, but acknowledge a manual retry immediately.
        setNotice(current => current ? next : null);
        timer = setTimeout(() => setNotice(next), 750);
      } else setNotice(next);
    }
    const unsubscribe = eventsApi.localServiceNoticeChanged(update);
    // A reload can miss the disconnect. A newer event always wins over this snapshot.
    void appApi.getLocalServiceNotice().then(value => {
      if (initial) update(value);
    }).catch(() => {});
    return () => {
      initial = false;
      clearTimeout(timer);
      unsubscribe();
    };
  }, []);

  if (!notice) return null;
  return (
    <div
      role="status"
      className="fixed top-[var(--window-chrome-strip-height)] left-1/2 z-(--act-z-system) mt-2 flex w-max max-w-[calc(100vw-32px)] -translate-x-1/2 items-center gap-2 rounded-act-lg border border-line bg-surface-raised px-3 py-2 text-act-xs text-text-main shadow-act-popover"
    >
      {notice === "reconnecting" ? "正在重新连接本机服务…" : null}
      {notice === "waiting-for-exit" ? "本机服务仍未退出，请关闭 ActSpace 后重试。" : null}
      {notice === "unavailable" ? (
        <>
          <span>{retryFailed ? "重连失败，请重试。" : "本机服务已断开"}</span>
          <Button size="xs" variant="secondary" onClick={() => {
            void appApi.retryLocalService().catch(() => setRetryFailed(true));
          }}>重新连接</Button>
        </>
      ) : null}
    </div>
  );
}
