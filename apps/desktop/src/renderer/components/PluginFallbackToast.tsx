import { useEffect, useState } from "react";
import { X } from "lucide-react";
import { IconButton } from "./ui/IconButton";
import { pluginsApi } from "../api/plugins";
import { Button } from "./ui/Button";
import { fallbackBanner, shouldShowFallback } from "./extensions/plugin-bundles-model";

const STORAGE_KEY = "actspace.plugin-fallback-notified";

function readNotified(): string | null {
  try { return window.localStorage.getItem(STORAGE_KEY); } catch { return null; }
}

function writeNotified(at: string): void {
  try { window.localStorage.setItem(STORAGE_KEY, at); } catch { /* 存不了就下次再提示一次 */ }
}

const VISIBLE_MS = 12_000;

/**
 * 启动后发生过回退（自写插件出错，回到了更低一级或已批准的版本）时，在主界面给一条一次性的提示；点「查看」打开 扩展 › 插件。
 * 条件和横幅一样（`shouldShowFallback`）；同一条回退记录只提示一次：提示过的 `FallbackRecord.at` 存在本机浏览器存储里，
 * 所以失败后重启过几次、第一次打开主界面时才提示，之后不再重复。
 */
export function PluginFallbackToast({ onOpen }: { onOpen: () => void }) {
  const [text, setText] = useState<string | null>(null);

  useEffect(() => {
    let canceled = false;
    void pluginsApi.getBundles().then((state) => {
      if (canceled || state.fallback === null || !shouldShowFallback(state)) return;
      if (readNotified() === state.fallback.at) return;
      writeNotified(state.fallback.at);
      setText(fallbackBanner(state.fallback, state.level, state.fallbackEdit).title);
    }).catch(() => undefined);
    return () => { canceled = true; };
  }, []);

  useEffect(() => {
    if (text === null) return;
    const timer = window.setTimeout(() => setText(null), VISIBLE_MS);
    return () => window.clearTimeout(timer);
  }, [text]);

  if (text === null) return null;
  return (
    <div
      role="status"
      className="fixed bottom-6 left-1/2 z-(--act-z-system) flex w-max max-w-[calc(100vw-32px)] -translate-x-1/2 items-center gap-2 rounded-act-pill border border-line bg-surface-raised py-1.5 pl-4 pr-1.5 text-act-xs text-text-main shadow-act-popover max-[880px]:bottom-16"
    >
      <span className="min-w-0 truncate" title={text}>{text}</span>
      <Button size="xs" shape="pill" onClick={() => { setText(null); onOpen(); }}>查看</Button>
      <IconButton label="关闭插件提示" tooltip={false} size="xs" shape="round" onClick={() => setText(null)}>
        <X size={14} />
      </IconButton>
    </div>
  );
}
