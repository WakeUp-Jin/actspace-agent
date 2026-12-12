import type { SpaceMemberView } from "@actspace/shared";
import { Folder } from "lucide-react";
import { AgentAvatar } from "../avatar/AgentAvatar";
import { serverMemberLine, serverModeOf, serverModelText, useServerMemberView } from "../roster/server-agent";

// 服务器成员的头部（界面规范第 23 节）：连不上、服务器已移除时头像变灰；元信息的模型位写服务器上的模型名，手写「手」；
// 工作目录是对方那条会话建会话时定的（`member.workDir`，只显示），第一次调用之前没有，就不写。

export function ServerMemberAvatar({ member, working }: { member: SpaceMemberView; working: boolean }) {
  const view = useServerMemberView(member);
  return <AgentAvatar id={member.agentId} avatar={member.avatar} size={40} working={working} off={view.state !== "connected"} />;
}

export function ServerMemberMeta({ member }: { member: SpaceMemberView }) {
  const view = useServerMemberView(member);
  const mode = serverModeOf(member, view);
  const line = serverMemberLine(view, mode);
  return (
    <>
      {member.workDir ? (
        <span className="inline-flex min-w-0 items-center gap-1.5" title={member.workDir}>
          <Folder size={12} aria-hidden="true" />
          <span className="truncate">工作目录 · <b className="font-medium text-text-muted">{member.workDir}</b></span>
        </span>
      ) : null}
      <span className="inline-flex min-w-0 items-center gap-1.5">
        模型 · <b className="font-medium text-text-muted">{mode === "hand" ? "手" : serverModelText(view)}</b>
      </span>
      {line.warn ? <span data-server-warn className="text-warning">{line.text}</span> : null}
    </>
  );
}

/** 输入区状态行里成员所在的位置：服务器成员写它所在的服务（和头部同一来源），读不到名字时写「服务器」。 */
export function ServerPlace({ member }: { member: SpaceMemberView }) {
  const view = useServerMemberView(member);
  return <>{view.hostName ?? "服务器"}</>;
}
