import { memo } from "react";
import { PlainButton } from "../../ui/PlainButton";
import { useSpaceNav } from "../nav/space-nav-context";
import { viewActions } from "../model/view-store";
import { COORD_TAB } from "../model/space-selectors";
import { AgentAvatar, SpaceAvatar } from "../avatar/AgentAvatar";
import { useSpaceSlice } from "./use-space-slice";
import { cn } from "../../ui/cn";

type Chip = { readonly status: "member" | "outside" | "deleted"; readonly name: string; readonly avatar: number | null; readonly local: boolean; readonly spaceAvatar: number | null };

/**
 * 协调 Agent 文字里的 `[[id]]`：行内小头像加名字。
 * 本 Space 的成员点一下开它的标签；不在本 Space 的进名册详情；已被删除的灰字、不可点。
 * `knownName` 是文字里自带的名字（成员不在时用来显示）。
 */
export const PartyChip = memo(function PartyChip({ spaceId, id, knownName, deleted = false }: {
  spaceId: string;
  id: string;
  knownName?: string;
  /** 调用方已经知道它被删了（名册里查不到）。 */
  deleted?: boolean;
}) {
  const nav = useSpaceNav();
  const chip = useSpaceSlice<Chip>(spaceId, (model) => {
    if (id === COORD_TAB) return { status: "member", name: "协调 Agent", avatar: null, local: false, spaceAvatar: model.detail?.space.avatar ?? 1 };
    const member = model.detail?.members.find((item) => item.agentId === id);
    if (member) return { status: "member", name: member.name, avatar: member.avatar, local: member.local, spaceAvatar: null };
    return { status: deleted ? "deleted" : "outside", name: knownName ?? "已删除的 Agent", avatar: null, local: false, spaceAvatar: null };
  }, (a, b) => a.status === b.status && a.name === b.name && a.avatar === b.avatar && a.local === b.local && a.spaceAvatar === b.spaceAvatar);

  const body = (
    <>
      {chip.spaceAvatar !== null
        ? <SpaceAvatar avatar={chip.spaceAvatar} size={16} />
        : <AgentAvatar id={id} avatar={chip.avatar} size={16} local={chip.local} deleted={chip.status === "deleted"} />}
      <span>{chip.name}</span>
    </>
  );
  const base = "mx-0.5 inline-flex items-center gap-1 rounded-act-pill bg-surface-subtle py-px pl-0.5 pr-1.5 align-[-3px] text-act-sm";
  if (chip.status === "deleted") {
    return <span className={cn(base, "text-text-faint")} data-party-chip="deleted">{body}</span>;
  }
  const open = () => {
    if (chip.status === "member") viewActions.openTab(spaceId, id);
    else nav.openRoster(id);
  };
  return (
    <PlainButton className={cn(base, "text-text-main hover:bg-hover-overlay")} data-party-chip={chip.status} onClick={open}>
      {body}
    </PlainButton>
  );
});
