import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";

/** 给读屏软件念一句话。没有 Provider 时什么都不做。 */
export type Announce = (text: string) => void;

const AnnounceContext = createContext<Announce>(() => {});

// 念过的话留这么久再清掉：读屏软件在内容换上去的那一刻就取走了文字，之后清掉不影响它念完。
// 一直留着的话，这块区域排在页面最后，跳到页面末尾或者一路读下去会把上一句再听一遍。
export const ANNOUNCEMENT_LIFETIME_MS = 7_000;

/**
 * 全应用共用的一块读屏播报区：一直在页面上、看不见，里面的内容一换，读屏软件等手头的话说完就念一遍（`polite`）。
 * 会一直变的内容（流式回复、消息列表）不要自己加 `aria-live`，否则每次变化都念；等它定下来再调 `useAnnounce()` 念一句结果。
 * 只留最新的一句，不排队。
 */
export function LiveAnnouncerProvider({ children }: { children: ReactNode }) {
  const [message, setMessage] = useState<{ id: number; text: string } | null>(null);
  const announce = useCallback<Announce>((text) => {
    const trimmed = text.trim();
    if (trimmed) setMessage((current) => ({ id: (current?.id ?? 0) + 1, text: trimmed }));
  }, []);
  useEffect(() => {
    if (!message) return undefined;
    const timer = window.setTimeout(() => setMessage(null), ANNOUNCEMENT_LIFETIME_MS);
    return () => window.clearTimeout(timer);
  }, [message]);
  return (
    <AnnounceContext.Provider value={announce}>
      {children}
      {/* `aria-live` 要显式写：模态弹层打开时别的内容会被设成 aria-hidden，带这个属性的区域不在其中。 */}
      <div className="sr-only" role="status" aria-live="polite" aria-atomic="true">
        {/* 同一句话连着念两次时文字没变，靠换节点让读屏软件再念一遍。 */}
        {message ? <span key={message.id}>{message.text}</span> : null}
      </div>
    </AnnounceContext.Provider>
  );
}

export function useAnnounce(): Announce {
  return useContext(AnnounceContext);
}
