import { ArrowLeft, ChevronRight } from "lucide-react";
import { cn } from "../../ui/cn";
import { IconButton } from "../../ui/IconButton";
import { PlainButton } from "../../ui/PlainButton";
import { SpaceAvatar } from "../avatar/AgentAvatar";
import { useSpaceModel } from "../model/space-store-registry";
import { viewActions } from "../model/view-store";

const NO_DRAG = "[-webkit-app-region:no-drag]";

/**
 * Space 设置页的标题栏面包屑（规范第 11 节）：← 返回、Space 头像加名字、›、「设置」。
 * 点返回或 Space 名都回到 Space；设置页本身不再画第二行标题。
 */
export function SpaceSettingsCrumb({ spaceId }: { spaceId: string }) {
  const detail = useSpaceModel(spaceId).detail;
  return (
    <div className="flex min-w-0 items-center gap-1 text-act-sm">
      <IconButton label="返回 Space" variant="ghost" size="sm" className={NO_DRAG} onClick={() => viewActions.closeSettings()}>
        <ArrowLeft size={14} aria-hidden="true" />
      </IconButton>
      {detail ? (
        <PlainButton
          type="button"
          onClick={() => viewActions.closeSettings()}
          className={cn("flex h-7 min-w-0 max-w-[220px] items-center gap-1.5 rounded-act-md px-1.5 text-text-muted transition-colors hover:bg-hover-overlay hover:text-text-main", NO_DRAG)}
        >
          <SpaceAvatar avatar={detail.space.avatar} size={18} />
          <span className="min-w-0 truncate">{detail.space.name}</span>
        </PlainButton>
      ) : null}
      <ChevronRight size={14} aria-hidden="true" className="shrink-0 text-text-faint" />
      <span className="shrink-0 font-medium text-text-main">设置</span>
    </div>
  );
}
