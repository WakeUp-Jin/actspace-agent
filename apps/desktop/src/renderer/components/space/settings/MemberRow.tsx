import { memo, useRef } from "react";
import type { AgentModelRef, SpaceMemberView } from "@actspace/shared";
import { updateAgent } from "../../../api/agents";
import { describeFailure } from "../../../hooks/use-async-load";
import { Button } from "../../ui/Button";
import { SettingTag } from "../../settings/SettingsPrimitives";
import { AgentAvatar } from "../avatar/AgentAvatar";
import { TemporaryTag } from "../roster/TemporaryTag";
import { engineModelText, engineOfAgentId } from "../roster/engine-agent";
import { AgentModelSelect } from "../dialogs/AgentModelSelect";
import { notifySpace } from "../toast/space-toast";
import { ServerMemberRow } from "./ServerMemberRow";
import { forgetAgentDetail, useAgentDetail } from "./use-agent-detail";

/** 设置 › 成员 的一行（规范 11）：头像、名字、局部标签、模型下拉、配置摘要（只读）、「移出」。 */
export type MemberRowProps = { member: SpaceMemberView; spaceId: string; onRemove: (member: SpaceMemberView) => void };

/** 服务器成员的行单独成一个组件：它不读名册详情，也没有模型下拉。 */
export const MemberRow = memo(function MemberRow(props: MemberRowProps) {
  return props.member.location === "server" ? <ServerMemberRow {...props} /> : <LocalMemberRow member={props.member} onRemove={props.onRemove} />;
});

const LocalMemberRow = memo(function LocalMemberRow({ member, onRemove }: { member: SpaceMemberView; onRemove: (member: SpaceMemberView) => void }) {
  const anchor = useRef<HTMLLIElement>(null);
  const { state, retry, replace } = useAgentDetail(member.agentId, anchor);

  const changeModel = (next: AgentModelRef | null) => {
    if (state.status !== "ready" || !state.detail) return;
    const before = state.detail;
    replace({ ...before, agent: { ...before.agent, model: next } });
    updateAgent(member.agentId, { model: next }).then(
      () => { forgetAgentDetail(member.agentId); notifySpace("模型已改"); },
      (failure: unknown) => { replace(before); notifySpace(describeFailure(failure, "没改成，请稍后重试。")); },
    );
  };

  const engine = engineOfAgentId(member.agentId);
  const config = state.status === "ready" ? state.detail?.config : undefined;
  const hasConfig = config && (config.bundles.length > 0 || config.contextFiles.length > 0);
  return (
    <li ref={anchor} className="flex flex-wrap items-start gap-x-4 gap-y-2.5 px-4 py-3">
      <div className="flex min-w-0 flex-1 basis-[220px] items-start gap-3">
        <AgentAvatar id={member.agentId} avatar={member.avatar} size={22} local={member.local} />
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 flex-wrap items-center gap-2 text-act-sm font-medium text-text-main">
            <span className="min-w-0 truncate">{member.name}</span>
            {engine ? <TemporaryTag /> : null}
            {member.local ? <SettingTag>只在这个 Space</SettingTag> : null}
          </div>
          {hasConfig ? (
            <div className="mt-1 flex flex-wrap items-center gap-1.5">
              {config.bundles.map((bundle) => <SettingTag key={`b-${bundle}`}>{bundle}</SettingTag>)}
              {config.contextFiles.map((file) => <code key={`c-${file}`} className="rounded-act-xs bg-surface-subtle px-1.5 py-0.5 font-mono text-act-xxs text-text-muted">{file}</code>)}
            </div>
          ) : null}
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-2 max-[600px]:w-full">
        <div className="w-[216px] max-[600px]:flex-1">
          {engine ? (
            <span className="text-act-xs text-text-muted">{engineModelText(state.status === "ready" ? state.detail?.agent.engineModel : undefined)}</span>
          ) : state.status === "ready" && state.detail ? (
            <AgentModelSelect value={state.detail.agent.model} onChange={changeModel} ariaLabel={`${member.name} 的模型`} />
          ) : state.status === "error" ? (
            <span className="flex items-center gap-2 text-act-xs text-text-muted">
              <span className="min-w-0 truncate">读取失败：{state.message}</span>
              <Button variant="secondary" size="xs" onClick={retry}>重试</Button>
            </span>
          ) : (
            <span role="status" className="text-act-xs text-text-faint">加载中…</span>
          )}
        </div>
        <Button variant="secondary" size="sm" aria-label={`移出「${member.name}」`} onClick={() => onRemove(member)}>移出</Button>
      </div>
    </li>
  );
});
