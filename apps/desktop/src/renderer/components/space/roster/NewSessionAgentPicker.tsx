import { useEffect, useState } from "react";
import { Box } from "lucide-react";
import type { AgentRecord } from "@actspace/shared";
import { listAgents } from "../../../api/agents";
import { listSpaces } from "../../../api/spaces";
import { draftAgentStore, useDraftAgentId } from "../../../session/draft-agent-store";
import { cn } from "../../ui/cn";
import { PlainButton } from "../../ui/PlainButton";
import { AgentAvatar } from "../avatar/AgentAvatar";
import { useRoster } from "../model/use-roster";
import { LoadFailure, LoadingNote } from "./LoadNotice";

/** 输入框占位（界面规范第 3 节）：普通会话、Agent 各一句。 */
export function newSessionPlaceholder(agent: Pick<AgentRecord, "name"> | null): string {
  return agent ? `对${agent.name}说…` : "说点什么，开始一个普通会话…";
}

/** 存在局部 Agent 且所在 Space 没归档：列表下加一句提示。任何一步读不到都当没有，不打扰。 */
function useHasLocalAgentInLiveSpace(): boolean {
  const [has, setHas] = useState(false);
  useEffect(() => {
    let alive = true;
    Promise.all([listAgents("all"), listSpaces()]).then(
      ([agents, spaces]) => {
        if (!alive) return;
        const live = new Set(spaces.filter((space) => !space.archivedAt).map((space) => space.id));
        setHas(agents.some((agent) => typeof agent.scope === "object" && "space" in agent.scope && live.has(agent.scope.space)));
      },
      () => undefined,
    );
    return () => { alive = false; };
  }, []);
  return has;
}

const OPTION_CLASS =
  "flex w-full min-w-0 items-center gap-2.5 rounded-act-md border px-2.5 py-2 text-left transition-colors";

function BaseTile({ size }: { size: number }) {
  return (
    <span aria-hidden="true" className="flex shrink-0 items-center justify-center rounded-act-md bg-surface-subtle text-text-muted" style={{ width: size, height: size }}>
      <Box size={Math.round(size * 0.5)} />
    </span>
  );
}

/**
 * 新建会话选 Agent（界面规范第 3 节）。选择记在 `draftAgentStore`，发送第一条消息时带 `agentId` 创建会话。
 * 只在还没有真会话的新建页里显示；输入框占位用 `newSessionPlaceholder`。
 */
export function NewSessionAgentPicker({ className }: { className?: string }) {
  const roster = useRoster();
  const selectedId = useDraftAgentId();
  const hasLocal = useHasLocalAgentInLiveSpace();
  const selected = selectedId ? roster.agents.find((agent) => agent.id === selectedId) ?? null : null;

  // 选中的 Agent 在这页开着的时候被删了：回到普通会话。
  useEffect(() => {
    if (selectedId && roster.status === "ready" && !selected) draftAgentStore.set(null);
  }, [selectedId, roster.status, selected]);

  return (
    <div className={cn("mx-auto flex w-full max-w-[560px] flex-col gap-4", className)} data-new-session-picker>
      <div>
        <h1 className="m-0 text-act-xl font-semibold text-text-main">新建会话</h1>
        <p className="mt-0.5 text-act-sm text-text-muted">选和谁开始。</p>
      </div>

      <div role="radiogroup" aria-label="和谁开始" className="flex max-h-[232px] flex-col gap-1.5 overflow-y-auto pr-0.5">
        <PlainButton
          role="radio"
          aria-checked={selectedId === null}
          className={cn(OPTION_CLASS, selectedId === null ? "border-text-main bg-surface" : "border-line bg-surface hover:border-line-strong")}
          onClick={() => draftAgentStore.set(null)}
        >
          <BaseTile size={28} />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-act-sm font-medium text-text-main">普通会话</span>
            <span className="block truncate text-act-xs text-text-muted">底座</span>
          </span>
        </PlainButton>
        {roster.agents.map((agent) => (
          <PlainButton
            key={agent.id}
            role="radio"
            aria-checked={selectedId === agent.id}
            className={cn(OPTION_CLASS, selectedId === agent.id ? "border-text-main bg-surface" : "border-line bg-surface hover:border-line-strong")}
            onClick={() => draftAgentStore.set(agent.id)}
          >
            <AgentAvatar id={agent.id} avatar={agent.avatar} size={22} />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-act-sm font-medium text-text-main">{agent.name}</span>
              <span className="block truncate text-act-xs text-text-muted">{agent.description}</span>
            </span>
          </PlainButton>
        ))}
      </div>
      {roster.status === "loading" ? <LoadingNote /> : null}
      {roster.status === "error" ? <LoadFailure message={roster.message ?? ""} onRetry={roster.retry} /> : null}
      {hasLocal ? <p className="text-act-xs text-text-faint">只在某个 Space 里的 Agent 不在这里，要用它，去那个 Space。</p> : null}

      <div className="flex flex-col items-center gap-1.5 pt-2 text-center">
        {selected ? <AgentAvatar id={selected.id} avatar={selected.avatar} size={56} /> : <BaseTile size={44} />}
        <h2 className="m-0 text-act-lg font-semibold text-text-main">{selected ? selected.name : "普通会话"}</h2>
        <p className="m-0 text-act-sm text-text-muted">{selected ? selected.description : "没有专门的角色，什么都能聊。"}</p>
      </div>
    </div>
  );
}
