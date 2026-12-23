import { memo } from "react";
import { User, Users } from "lucide-react";
import { cn } from "../../ui/cn";
import { AgentAvatar, SpaceAvatar } from "../avatar/AgentAvatar";
import type { ResolvedParty } from "../model/space-selectors";
import { SourceIcon, type SourceIconSize } from "./SourceIcon";

const TILE_CLASS: Record<SourceIconSize, string> = {
  16: "size-4 rounded-act-pill",
  18: "size-[18px] rounded-act-pill",
  22: "size-[22px] rounded-act-pill",
};
const ICON_PX: Record<SourceIconSize, number> = { 16: 10, 18: 11, 22: 13 };

export type PartyAvatarProps = {
  party: ResolvedParty;
  /** 协调 Agent 用 Space 头像。 */
  spaceAvatar: number;
  size: SourceIconSize;
  /** 等你决定：头像右下角黄点。 */
  awaiting?: boolean;
  className?: string;
};

/** 把「对方是谁」画成头像：用户是人形图块，协调 Agent 是 Space 头像，成员是 Agent 头像，外部来源是来源图标块。 */
export const PartyAvatar = memo(function PartyAvatar({ party, spaceAvatar, size, awaiting = false, className = "" }: PartyAvatarProps) {
  switch (party.kind) {
    case "user":
      return (
        <span className={cn("inline-grid shrink-0 place-items-center bg-surface-subtle text-text-muted", TILE_CLASS[size], className)} aria-hidden="true">
          <User size={ICON_PX[size]} />
        </span>
      );
    case "external":
      return <SourceIcon source={party.source} size={size} className={className} />;
    case "coordinator":
      return (
        <span className={cn("relative inline-flex shrink-0", className)}>
          <SpaceAvatar avatar={spaceAvatar} size={size} />
          {awaiting ? <span className="absolute -bottom-px -right-px size-1.5 rounded-act-pill border border-surface bg-warning motion-safe:animate-pulse" /> : null}
        </span>
      );
    case "agent":
      return <AgentAvatar id={party.key} avatar={party.avatar} size={size} local={party.local} deleted={party.deleted} awaiting={awaiting} className={className} />;
  }
});

/** 「全部」图块：通知给全体时代替逐个成员头像，样式同用户图块。 */
export function AllTile({ size, className = "" }: { size: SourceIconSize; className?: string }) {
  return (
    <span className={cn("inline-grid shrink-0 place-items-center bg-surface-subtle text-text-muted", TILE_CLASS[size], className)} aria-hidden="true">
      <Users size={ICON_PX[size]} />
    </span>
  );
}
