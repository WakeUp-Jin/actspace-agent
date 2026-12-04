import { memo } from "react";
import type { ResolvedParty } from "../model/space-selectors";
import { PartyAvatar as BasePartyAvatar } from "../panel/PartyAvatar";

export type { SourceIconSize as PartyAvatarSize } from "../panel/SourceIcon";

/**
 * 对话块里的头像：用户是人形图块、协调 Agent 是 Space 头像、成员是 Agent 头像、外部来源是来源图标块。
 * 协调 Agent 要 Space 头像序号（`spaceAvatar`），其余忽略它。
 */
export const PartyAvatar = memo(function PartyAvatar({ party, size, spaceAvatar = 1, awaiting = false, className = "" }: {
  party: ResolvedParty;
  size: 16 | 18 | 22;
  spaceAvatar?: number;
  awaiting?: boolean;
  className?: string;
}) {
  return <BasePartyAvatar party={party} spaceAvatar={spaceAvatar} size={size} awaiting={awaiting} className={className} />;
});
