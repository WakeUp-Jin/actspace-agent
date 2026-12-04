import { useEffect, useRef, type ReactNode } from "react";
import { Archive, ArrowLeft, Rss, Settings2, Users, type LucideIcon } from "lucide-react";
import { Button } from "../../ui/Button";
import { SpaceAvatar } from "../avatar/AgentAvatar";
import { leaveRemovedSpace } from "../model/space-flow";
import { useSpaceModel, useSpaceStoreActions } from "../model/space-store-registry";
import { useSpaceView, viewActions, type SettingsSection } from "../model/view-store";
import { useSpaceNav } from "../nav/space-nav-context";
import { LoadFailure, LoadingNote } from "../roster/LoadNotice";
import { notifySpace } from "../toast/space-toast";
import { BasicSection } from "./BasicSection";
import { DangerSection } from "./DangerSection";
import { MembersSection } from "./MembersSection";
import { SubscriptionsSection } from "./SubscriptionsSection";
import { PlainButton } from "../../ui/PlainButton";

const SECTIONS: readonly { readonly key: SettingsSection; readonly label: string; readonly Icon: LucideIcon }[] = [
  { key: "basic", label: "基本", Icon: Settings2 },
  { key: "subscriptions", label: "订阅", Icon: Rss },
  { key: "members", label: "成员", Icon: Users },
  { key: "danger", label: "归档与删除", Icon: Archive },
];

/**
 * Space 设置页（规范第 11 节）：整页替换中栏。顶部「返回」加 Space 头像加名字；左边 168px 竖导航，窄的时候（按容器宽度，
 * 不看窗口）变横排；右边是当前分区。这里只管外壳和导航，每个分区一个文件。
 */
export function SpaceSettingsPage({ spaceId }: { spaceId: string }) {
  const model = useSpaceModel(spaceId);
  const actions = useSpaceStoreActions(spaceId);
  const nav = useSpaceNav();
  const section = useSpaceView((state) => state.settingsSection);
  const detail = model.detail;
  const archived = detail?.space.state === "archived";

  // Space 被删了：toast 并切走（只做一次）。
  const left = useRef(false);
  useEffect(() => {
    if (model.phase !== "missing" || left.current) return;
    left.current = true;
    notifySpace("这个 Space 已被删除");
    leaveRemovedSpace(nav, spaceId);
  }, [model.phase, nav, spaceId]);
  // 已归档的 Space 进不了设置页。
  useEffect(() => { if (archived) viewActions.closeSettings(); }, [archived]);

  let content: ReactNode = null;
  if (model.phase === "error" && !detail) {
    content = <LoadFailure message={model.message ?? "请稍后重试。"} onRetry={() => actions?.retry()} />;
  } else if (!detail || archived) {
    content = model.phase === "missing" ? null : <LoadingNote />;
  } else if (section === "basic") {
    content = <BasicSection detail={detail} />;
  } else if (section === "subscriptions") {
    content = <SubscriptionsSection spaceId={spaceId} />;
  } else if (section === "members") {
    content = <MembersSection detail={detail} />;
  } else {
    content = <DangerSection detail={detail} />;
  }

  return (
    <div className="@container h-full min-h-0 overflow-y-auto" data-testid="space-settings">
      <div className="mx-auto w-full max-w-[980px] px-6 pb-14 pt-4 @max-[640px]:px-4">
        <header className="flex min-w-0 items-center gap-2.5">
          <Button variant="ghost" size="sm" onClick={() => viewActions.closeSettings()}>
            <ArrowLeft size={14} aria-hidden="true" />返回
          </Button>
          {detail ? <SpaceAvatar avatar={detail.space.avatar} size={18} /> : null}
          {detail ? <b className="min-w-0 truncate text-act-sm font-semibold text-text-main">{detail.space.name}</b> : null}
        </header>
        <div className="mt-5 grid grid-cols-[168px_minmax(0,1fr)] items-start gap-7 @max-[640px]:grid-cols-1 @max-[640px]:gap-4">
          <nav aria-label="Space 设置" className="flex flex-col gap-0.5 @max-[640px]:flex-row @max-[640px]:overflow-x-auto @max-[640px]:pb-1">
            <div className="px-2 pb-1.5 text-act-xs font-medium text-text-faint @max-[640px]:hidden">Space 设置</div>
            {SECTIONS.map(({ key, label, Icon }) => (
              <PlainButton
                key={key}
                type="button"
                aria-current={section === key ? "page" : undefined}
                onClick={() => viewActions.setSettingsSection(key)}
                className="flex h-9 shrink-0 items-center gap-2 rounded-act-md px-2 text-act-sm font-medium text-text-muted transition-colors hover:bg-hover-overlay hover:text-text-main aria-[current=page]:bg-selected aria-[current=page]:text-text-main"
              >
                <Icon size={15} aria-hidden="true" />
                {label}
              </PlainButton>
            ))}
          </nav>
          <div className="min-w-0">{content}</div>
        </div>
      </div>
    </div>
  );
}
