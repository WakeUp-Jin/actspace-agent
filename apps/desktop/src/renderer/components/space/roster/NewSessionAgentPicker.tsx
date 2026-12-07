import { useEffect, useState, type ReactNode } from "react";
import { Box, Check, ChevronDown, Users } from "lucide-react";
import type { AgentRecord } from "@actspace/shared";
import { listAgents } from "../../../api/agents";
import { listSpaces } from "../../../api/spaces";
import { draftAgentStore, useDraftAgentId } from "../../../session/draft-agent-store";
import { TEXT_BUTTON_CLASS } from "../../composer/RunTargetRow";
import { cn } from "../../ui/cn";
import { Menu, MenuContent, MenuItem, MenuLabel, MenuSeparator, MenuTrigger } from "../../ui/Menu";
import { PlainButton } from "../../ui/PlainButton";
import { AgentAvatar } from "../avatar/AgentAvatar";
import { useEngineStatus } from "../model/use-engine";
import { useRoster } from "../model/use-roster";
import { useSpaceNav } from "../nav/space-nav-context";
import { TemporaryTag } from "./TemporaryTag";
import { engineOfAgent, unavailableText } from "./engine-agent";

/** 输入框占位（界面规范第 3 节）：普通会话、Agent 各一句。 */
export function newSessionPlaceholder(agent: Pick<AgentRecord, "name"> | null): string {
  return agent ? `对${agent.name}说…` : "说点什么，开始一个普通会话…";
}

/** 存在局部 Agent 且所在 Space 没归档：菜单底部加一句提示。任何一步读不到都当没有，不打扰。 */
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

function BaseTile({ size }: { size: number }) {
  return (
    <span aria-hidden="true" className="flex shrink-0 items-center justify-center rounded-act-md bg-surface-subtle text-text-muted" style={{ width: size, height: size }}>
      <Box size={Math.round(size * 0.5)} />
    </span>
  );
}

/** 当前草稿选中的 Agent（null 是普通会话）。选中的在这页开着时被删了：回到普通会话。 */
function useSelectedAgent(): { selected: AgentRecord | null } {
  const roster = useRoster();
  const selectedId = useDraftAgentId();
  const selected = selectedId ? roster.agents.find((agent) => agent.id === selectedId) ?? null : null;
  useEffect(() => {
    if (selectedId && roster.status === "ready" && !selected) draftAgentStore.set(null);
  }, [selectedId, roster.status, selected]);
  return { selected };
}

/** 菜单里的一个 Agent。外部引擎 Agent 带「临时」；本机没装它的命令时标「不可用」、不能选，悬停写原因。 */
function AgentMenuRow({ agent, selected }: { agent: AgentRecord; selected: boolean }) {
  const engine = engineOfAgent(agent);
  const status = useEngineStatus(engine);
  const unavailable = engine !== undefined && status.status === "ready" && !status.available;
  const reason = engine && unavailable ? unavailableText(engine, status.status === "ready" ? status.reason : undefined) : undefined;
  return (
    <MenuItem role="menuitemradio" aria-checked={selected} textValue={agent.name} disabled={unavailable} className="py-1" onSelect={() => draftAgentStore.set(agent.id)}>
      <AgentAvatar id={agent.id} avatar={agent.avatar} size={22} off={unavailable} />
      <span className="flex min-w-0 flex-1 flex-col leading-tight" title={reason}>
        <span className="flex min-w-0 items-center gap-1.5">
          <span className="truncate">{agent.name}</span>
          {engine ? <TemporaryTag /> : null}
        </span>
        {unavailable ? <span className="truncate text-act-xxs text-warning">不可用</span> : engine ? null : <span className="truncate text-act-xxs text-text-faint">{agent.description}</span>}
      </span>
      {selected ? <Check className="shrink-0" size={14} aria-hidden="true" /> : null}
    </MenuItem>
  );
}

/**
 * 标题名字按钮和运行目标行的选择器共用的菜单（界面规范第 3 节）：普通会话、名册里的全局 Agent、去名册。
 * 选择记在 `draftAgentStore`，发送第一条消息时带 `agentId` 创建会话。`children` 是触发器（asChild）。
 */
function AgentMenu({ children }: { children: ReactNode }) {
  const roster = useRoster();
  const selectedId = useDraftAgentId();
  const hasLocal = useHasLocalAgentInLiveSpace();
  const { openRoster } = useSpaceNav();
  return (
    <Menu>
      <MenuTrigger asChild>{children}</MenuTrigger>
      <MenuContent className="max-h-[360px] w-[300px] overflow-y-auto">
        <MenuLabel>和谁开始</MenuLabel>
        <MenuItem role="menuitemradio" aria-checked={selectedId === null} textValue="普通会话" className="py-1" onSelect={() => draftAgentStore.set(null)}>
          <BaseTile size={22} />
          <span className="min-w-0 flex-1 truncate">普通会话</span>
          {selectedId === null ? <Check className="shrink-0" size={14} aria-hidden="true" /> : null}
        </MenuItem>
        {roster.agents.map((agent) => <AgentMenuRow key={agent.id} agent={agent} selected={selectedId === agent.id} />)}
        {roster.status === "loading" ? <MenuItem disabled className="text-text-faint">正在读取名册…</MenuItem> : null}
        {roster.status === "error" ? <MenuItem onSelect={() => roster.retry()}>名册没读到，重试</MenuItem> : null}
        <MenuSeparator />
        <MenuItem onSelect={() => openRoster()}>
          <Users className="shrink-0 text-text-muted" size={14} aria-hidden="true" />
          <span>去名册管理 Agent</span>
        </MenuItem>
        {hasLocal ? <p className="m-0 px-2 pb-1 pt-1.5 text-act-xs text-text-faint">只在某个 Space 里的 Agent 不在这里，要用它，去那个 Space。</p> : null}
      </MenuContent>
    </Menu>
  );
}

/**
 * 新建页的标题块（界面规范第 3 节）：头像、「和 {名字} 开始」（名字可点开菜单）、一句说明。
 * 只在还没有真会话的新建页里显示；输入框占位用 `newSessionPlaceholder`。
 */
export function NewSessionHero({ className }: { className?: string }) {
  const { selected } = useSelectedAgent();
  const name = selected ? selected.name : "普通会话";
  return (
    <div className={cn("mx-auto flex w-full max-w-[560px] flex-col items-center gap-2 text-center", className)} data-new-session-hero>
      {selected ? <AgentAvatar id={selected.id} avatar={selected.avatar} size={48} /> : <BaseTile size={48} />}
      <h1 className="m-0 flex flex-wrap items-center justify-center gap-1 text-act-xl font-semibold text-text-main">
        <span>和</span>
        <AgentMenu>
          <PlainButton
            aria-label={`选择和谁开始，当前是${name}`}
            className="inline-flex max-w-[320px] items-center gap-1 rounded-act-sm px-1.5 font-semibold text-text-main outline-none transition-colors duration-(--motion-fast) hover:bg-hover-overlay data-[state=open]:bg-hover-overlay"
          >
            <span className="min-w-0 truncate">{name}</span>
            <ChevronDown className="shrink-0 opacity-70" size={16} aria-hidden="true" />
          </PlainButton>
        </AgentMenu>
        <span>开始</span>
      </h1>
      {selected?.description ? <p className="m-0 text-act-sm text-text-muted">{selected.description}</p> : null}
    </div>
  );
}

/** 运行目标行最前面的 Agent 选择器：16px 头像（普通会话用小底座图标）加名字，样式和行里的文字按钮一致。 */
export function NewSessionAgentChip() {
  const { selected } = useSelectedAgent();
  const name = selected ? selected.name : "普通会话";
  return (
    <AgentMenu>
      <PlainButton aria-label="选择和谁开始" className={cn(TEXT_BUTTON_CLASS, "text-text-main")}>
        {selected ? <AgentAvatar id={selected.id} avatar={selected.avatar} size={16} /> : <BaseTile size={16} />}
        <span className="min-w-0 truncate">{name}</span>
        <ChevronDown className="shrink-0 opacity-70" size={12} aria-hidden="true" />
      </PlainButton>
    </AgentMenu>
  );
}
