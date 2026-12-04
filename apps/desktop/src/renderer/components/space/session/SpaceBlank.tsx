import { memo } from "react";
import type { SpaceDetail } from "@actspace/shared";
import { AgentAvatar, SpaceAvatar } from "../avatar/AgentAvatar";
import { viewActions } from "../model/view-store";
import { AddMemberDialogButton } from "./AddMemberButton";
import { PlainButton } from "../../ui/PlainButton";

const CREW_CLASS =
  "flex flex-col items-center gap-1.5 rounded-act-md p-1 text-act-xs text-text-muted transition-colors duration-(--motion-fast) hover:text-text-main focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-focus-ring";

/** 空 Space 页（规范第 7 节）：星空背景、Space 头像、名字、一句话；有成员时头像可点开标签。 */
export const SpaceBlank = memo(function SpaceBlank({ spaceId, detail, readOnly }: { spaceId: string; detail: SpaceDetail; readOnly: boolean }) {
  const { space, members } = detail;
  return (
    <div className="relative flex min-h-full items-center justify-center overflow-hidden" data-testid="space-blank">
      <div className="space-sky" aria-hidden="true">
        <div className="space-sky-stars" />
        <div className="space-sky-grid" />
      </div>
      <div className="relative z-1 flex flex-col items-center gap-5 px-6 py-12 text-center">
        <SpaceAvatar avatar={space.avatar} size={56} className="space-pop" />
        <h2 className="m-0 text-act-lg font-semibold text-text-main">{space.name}</h2>
        {members.length > 0 ? (
          <>
            <ul className="m-0 flex list-none flex-wrap justify-center gap-5 p-0">
              {members.map((member, index) => (
                <li key={member.agentId}>
                  <PlainButton type="button" className={CREW_CLASS} onClick={() => viewActions.openTab(spaceId, member.agentId)}>
                    <span className="space-float inline-flex" style={{ animationDelay: `${-index * 1.4}s` }}>
                      <AgentAvatar id={member.agentId} avatar={member.avatar} size={40} local={member.local} />
                    </span>
                    {member.name}
                  </PlainButton>
                </li>
              ))}
            </ul>
            <p className="m-0 text-act-xs text-text-faint">{readOnly ? "这个 Space 还没有对话记录。" : "说说要做什么，协调 Agent 会派给合适的人。"}</p>
          </>
        ) : (
          <>
            <p className="m-0 max-w-[46ch] text-act-sm text-text-muted">
              {readOnly ? "这个 Space 是空的，没有对话记录。" : "这个 Space 还是空的。说一件事，协调 Agent 会从名册里拉人。"}
            </p>
            {readOnly ? null : <AddMemberDialogButton spaceId={spaceId} memberAgentIds={[]} />}
          </>
        )}
      </div>
    </div>
  );
});

