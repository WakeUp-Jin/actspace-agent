import type { CSSProperties } from "react";
import { ChevronLeft, Plus } from "lucide-react";
import { goBack, navigate } from "../../app/router";
import { setTheme, useTheme, type ThemePreference } from "../../app/theme";
import { useWide } from "../../app/use-wide";
import { useHosts } from "../../connection/use-hosts";
import { HeaderButton, PageHeader } from "../../ui/PageHeader";
import { Pressable } from "../../ui/Pressable";
import { Segmented } from "../../ui/Segmented";
import { HostRow } from "../hosts/HostRow";
import { waitingCount } from "../hosts/host-status";

const THEME_OPTIONS = [{ value: "system", label: "跟随系统" }, { value: "light", label: "浅色" }, { value: "dark", label: "深色" }] as const satisfies readonly { value: ThemePreference; label: string }[];

/** 设置（规范 §6.5）：服务器列表 · 添加服务器 · 外观 · 版本说明。 */
export function SettingsPage() {
  const wide = useWide();
  const state = useHosts();
  const { preference } = useTheme();
  return (
    <div className="page">
      <PageHeader title="设置" left={wide ? <span className="w-2" /> : <HeaderButton label="返回" onClick={goBack}><ChevronLeft size={22} aria-hidden /></HeaderButton>} />
      <div className="page-scroll no-scrollbar">
        <div className="mx-auto max-w-[560px] px-4 pb-[calc(env(safe-area-inset-bottom)+32px)] pt-5">
          <h2 className="setting-label m-0">服务器</h2>
          <div className="inset-group" style={{ "--row-inset": "42px" } as CSSProperties}>
            {state.hosts.map(host => <HostRow key={host.hostId} host={host} waiting={waitingCount(state.pendingApprovals, host.hostId)} chevron onClick={() => navigate({ name: "server", hostId: host.hostId })} />)}
            <Pressable className="inset-row flex min-h-12 items-center gap-2 px-3.5 text-act-base text-text-muted" onClick={() => navigate({ name: "connect" })}><Plus size={16} aria-hidden />添加服务器</Pressable>
          </div>
          <h2 className="setting-label m-0 mt-6">外观</h2>
          <div className="inset-group">
            <div className="setting-row">
              <span>主题</span>
              <Segmented compact label="主题" value={preference} options={THEME_OPTIONS} onChange={setTheme} />
            </div>
          </div>
          <p className="m-0 mt-8 text-balance px-1 text-center text-act-xs leading-relaxed text-text-faint"><span className="inline-block">ActSpace 手机端 · 网页 <span className="tabular-nums">{__APP_VERSION__}</span></span>{" · "}<span className="inline-block">连接未加密，只在信任的网络使用</span></p>
        </div>
      </div>
    </div>
  );
}
