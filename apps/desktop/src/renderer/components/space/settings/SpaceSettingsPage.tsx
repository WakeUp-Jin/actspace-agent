import { useEffect, useRef, type ReactNode } from "react";
import { Archive, Rss, Settings2, Users, type LucideIcon } from "lucide-react";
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
 * Space 设置页（规范第 11 节）：整页替换中栏。没有自己的标题行，返回和 Space 名在标题栏面包屑里（SpaceSettingsCrumb）；
 * 左边 160px 竖导航、右边最宽 640px 的当前分区，都和面包屑左对齐；窄的时候（按容器宽度，不看窗口）导航变横排。
 * 这里只管外壳和导航，每个分区一个文件。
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
      <div className="w-full px-4 pb-14 pt-2">
        <div className="grid grid-cols-[160px_minmax(0,640px)] items-start gap-10 @max-[640px]:grid-cols-1 @max-[640px]:gap-4">
          <nav aria-label="Space 设置" className="-ml-2 flex flex-col gap-0.5 @max-[640px]:flex-row @max-[640px]:overflow-x-auto @max-[640px]:pb-1">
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
