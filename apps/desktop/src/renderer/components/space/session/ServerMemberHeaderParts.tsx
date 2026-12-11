import type { SpaceMemberView } from "@actspace/shared";
import { AgentAvatar } from "../avatar/AgentAvatar";
import { serverMemberLine, serverModeOf, serverModelText, useServerAgentView } from "../roster/server-agent";

// 服务器成员的头部（界面规范第 23 节）：连不上、服务器已移除时头像变灰；元信息的模型位写服务器上的模型名，手写「手」；服务器没有本机的工作目录，不写。

export function ServerMemberAvatar({ member, working }: { member: SpaceMemberView; working: boolean }) {
  const view = useServerAgentView({ id: member.agentId });
  return <AgentAvatar id={member.agentId} avatar={member.avatar} size={40} working={working} off={view.state !== "connected"} />;
}

export function ServerMemberMeta({ member }: { member: SpaceMemberView }) {
  const view = useServerAgentView({ id: member.agentId });
  const mode = serverModeOf(member, view);
  const line = serverMemberLine(view, mode);
  return (
    <>
      <span className="inline-flex min-w-0 items-center gap-1.5">
        模型 · <b className="font-medium text-text-muted">{mode === "hand" ? "手" : serverModelText(view)}</b>
      </span>
      {line.warn ? <span data-server-warn className="text-warning">{line.text}</span> : null}
    </>
  );
}
