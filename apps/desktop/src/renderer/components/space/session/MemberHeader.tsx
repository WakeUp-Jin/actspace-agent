import { memo, useState } from "react";
import { GitBranch, Plus, Settings } from "lucide-react";
import type { SpaceMemberView } from "@actspace/shared";
import { Button } from "../../ui/Button";
import { IconButton } from "../../ui/IconButton";
import { AgentAvatar } from "../avatar/AgentAvatar";
import { MemberSettingsDialog } from "../dialogs/MemberSettingsDialog";
import { STATUS_LABEL } from "../model/space-selectors";
import { useAgent } from "../model/use-roster";
import { useSpaceModel } from "../model/space-store-registry";
import { KeepAgentDialog } from "../roster/KeepAgentDialog";
import { ServerTag } from "../roster/ServerTag";
import { TemporaryTag } from "../roster/TemporaryTag";
import { engineModelText, engineOfAgent, engineOfAgentId } from "../roster/engine-agent";
import { modelLabelOf } from "../roster/agent-model-options";
import { STATUS_TEXT_CLASS, StatusMark } from "../status/StatusMark";
import { ServerMemberAvatar, ServerMemberMeta } from "./ServerMemberHeaderParts";
import { WorkDirMeta } from "./WorkDirMeta";
import { useSessionModels } from "./use-session-models";
import { cn } from "../../ui/cn";

const META_CLASS = "inline-flex min-w-0 items-center gap-1.5";
const TAG_CLASS = "inline-flex h-5 items-center rounded-act-xs bg-surface-subtle px-1.5 text-act-xs text-text-muted";

/** 成员对话的头部（规范第 8 节）：头像、名字、状态胶囊、局部标签、说明、工作目录 · 模型；右侧「设置」和「+ 留下」。 */
export const MemberHeader = memo(function MemberHeader({ spaceId, member, sessionWorkspaceRoot, sessionWorkspaceResolved = true }: { spaceId: string; member: SpaceMemberView; sessionWorkspaceRoot?: string; sessionWorkspaceResolved?: boolean }) {
  const model = useSpaceModel(spaceId);
  const archived = model.detail?.space.state === "archived";
  const { agent } = useAgent(member.agentId);
  const models = useSessionModels();
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [keepOpen, setKeepOpen] = useState(false);
  const spaceWorkDir = model.detail?.space.workDir;
  const knownMemberWorkDir = member.worktree?.path || member.workDir;
  const fallbackWorkDir = sessionWorkspaceResolved ? spaceWorkDir || "默认工作区" : spaceWorkDir ? undefined : "默认工作区";
  const workDir = sessionWorkspaceRoot || knownMemberWorkDir || fallbackWorkDir;
  const engine = engineOfAgent(agent) ?? engineOfAgentId(member.agentId);
  const server = member.location === "server";
  return (
    <header className="flex items-start gap-3 px-[var(--conversation-inline-padding)] pt-4 pb-3" aria-label={`${member.name} 的信息`}>
      {server ? (
        <ServerMemberAvatar member={member} working={member.status === "working" && !archived} />
      ) : (
        <AgentAvatar id={member.agentId} avatar={member.avatar} size={40} local={member.local} working={member.status === "working" && !archived} />
      )}
      <div className="flex min-w-0 flex-1 flex-col gap-1.5">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <h1 className="m-0 truncate text-act-lg font-semibold leading-tight text-text-main">{member.name}</h1>
          <span className={cn("inline-flex h-[22px] items-center gap-1.5 rounded-act-pill bg-surface-subtle px-2 text-act-xs font-medium", STATUS_TEXT_CLASS[member.status])}>
            <StatusMark status={member.status} />
            {STATUS_LABEL[member.status]}
          </span>
          {engine ? <TemporaryTag /> : null}
          {server ? <ServerTag /> : null}
          {member.local ? <span className={TAG_CLASS}>只在这个 Space</span> : null}
        </div>
        {member.description ? <p className="m-0 text-act-sm leading-5 text-text-muted">{member.description}</p> : null}
        <p className="m-0 flex flex-wrap items-center gap-x-3.5 gap-y-1 text-act-xs text-text-faint">
          {server ? <ServerMemberMeta member={member} /> : (
            <>
              {workDir ? <WorkDirMeta workDir={workDir} /> : null}
              <span className={META_CLASS}>
                模型 · <b className="font-medium text-text-muted">{engine ? engineModelText(agent?.engineModel) : agent ? modelLabelOf(agent.model, models) : "…"}</b>
              </span>
            </>
          )}
        </p>
      </div>
      {archived ? null : (
        <div className="flex shrink-0 items-center gap-1.5">
          {member.local ? (
            <Button variant="secondary" size="sm" onClick={() => setKeepOpen(true)}>
              <Plus size={14} aria-hidden="true" />
              留下
            </Button>
          ) : null}
          <IconButton label="设置" onClick={() => setSettingsOpen(true)}>
            <Settings size={16} aria-hidden="true" />
          </IconButton>
        </div>
      )}
      {settingsOpen ? <MemberSettingsDialog open={settingsOpen} onOpenChange={setSettingsOpen} member={member} /> : null}
      {keepOpen ? (
        <KeepAgentDialog agent={{ id: member.agentId, name: member.name, avatar: member.avatar }} onClose={() => setKeepOpen(false)} />
      ) : null}
    </header>
  );
});

/** 成员对话第一行：和先到的人改同一个仓库，在自己的工作树里工作（有 worktree 字段才写）。 */
export function WorktreeLine({ spaceId, member }: { spaceId: string; member: SpaceMemberView }) {
  const model = useSpaceModel(spaceId);
  if (!member.worktree) return null;
  const earlier = (model.detail?.members ?? [])
    .filter((other) => other.agentId !== member.agentId && other.joinedAt < member.joinedAt && !other.worktree)
    .sort((a, b) => a.joinedAt.localeCompare(b.joinedAt))[0];
  const first = earlier ?? (model.detail?.members ?? []).filter((other) => other.agentId !== member.agentId).sort((a, b) => a.joinedAt.localeCompare(b.joinedAt))[0];
  const who = first?.name ?? "先到的人";
  return (
    <p className="m-0 flex min-w-0 items-center gap-1.5 px-[var(--conversation-inline-padding)] text-act-xs leading-5 text-text-faint" data-testid="worktree-line">
      <GitBranch size={12} className="shrink-0" aria-hidden="true" />
      <span className="min-w-0 truncate" title={member.worktree.path}>
        和 {who} 改同一个仓库，我在工作树 <code className="text-text-muted">{member.worktree.path}</code> 里工作
      </span>
    </p>
  );
}

