import { useEffect, useState, type ReactNode } from "react";
import { Check, ChevronDown, Users } from "lucide-react";
import { serverAgentId, type AgentRecord } from "@actspace/shared";
import { listAgents } from "../../../api/agents";
import { listSpaces } from "../../../api/spaces";
import { useRunTargetContext } from "../../../target/run-target-context";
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
import { isServerAgent, serverHostIdOf, serverPlaceText, useServerAgentView } from "./server-agent";
import { ServerTag } from "./ServerTag";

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

/**
 * 当前草稿选中的 Agent（null 是普通会话）。选中的在这页开着时被删了：回到普通会话。
 * 运行目标已经是某台服务器时（选了服务器 Agent，或从设置里新建的远程会话）选中的就是这台服务器的 Agent。
 */
function useSelectedAgent(): { selected: AgentRecord | null } {
  const roster = useRoster();
  const draftId = useDraftAgentId();
  const { target } = useRunTargetContext();
  const draft = draftId ? roster.agents.find((agent) => agent.id === draftId) ?? null : null;
  const hosted = target.kind === "remote" ? roster.agents.find((agent) => agent.id === serverAgentId(target.hostId)) ?? null : null;
  useEffect(() => {
    if (draftId && roster.status === "ready" && !draft) draftAgentStore.set(null);
  }, [draftId, roster.status, draft]);
  return { selected: hosted ?? draft };
}

/** 选一个 Agent：服务器 Agent 把运行目标设成这台服务器，别的 Agent 和普通会话回到本机。 */
function useChooseAgent(): (agent: AgentRecord | null) => void {
  const { choices } = useRunTargetContext();
  const selectHost = choices?.selectHost;
  return (agent) => {
    draftAgentStore.set(agent?.id ?? null);
    selectHost?.(agent && isServerAgent(agent) ? serverHostIdOf(agent.id) : null);
  };
}

/** 菜单里的一个 Agent。外部引擎 Agent 带「临时」；本机没装它的命令时标「不可用」、不能选，悬停写原因。 */
function AgentMenuRow({ agent, selected, onChoose }: { agent: AgentRecord; selected: boolean; onChoose: (agent: AgentRecord) => void }) {
  const engine = engineOfAgent(agent);
  const status = useEngineStatus(engine);
  const unavailable = engine !== undefined && status.status === "ready" && !status.available;
  const reason = engine && unavailable ? unavailableText(engine, status.status === "ready" ? status.reason : undefined) : undefined;
  return (
    <MenuItem role="menuitemradio" aria-checked={selected} textValue={agent.name} disabled={unavailable} className="py-1" onSelect={() => onChoose(agent)}>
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

/** 菜单里的服务器 Agent：只列配了模型的（手不能单独聊），带「服务器」；说明写模型名。 */
function ServerAgentMenuRow({ agent, selected, onChoose }: { agent: AgentRecord; selected: boolean; onChoose: (agent: AgentRecord) => void }) {
  const view = useServerAgentView(agent);
  if (view.role !== "agent") return null;
  return (
    <MenuItem role="menuitemradio" aria-checked={selected} textValue={agent.name} className="py-1" onSelect={() => onChoose(agent)}>
      <AgentAvatar id={agent.id} avatar={agent.avatar} size={22} off={view.state !== "connected"} />
      <span className="flex min-w-0 flex-1 flex-col leading-tight">
        <span className="flex min-w-0 items-center gap-1.5">
          <span className="truncate">{agent.name}</span>
          <ServerTag />
        </span>
        <span className="truncate text-act-xxs text-text-faint">{serverPlaceText(view)}</span>
      </span>
      {selected ? <Check className="shrink-0" size={14} aria-hidden="true" /> : null}
    </MenuItem>
  );
}

/**
 * 运行目标行选择器的菜单（界面规范第 3 节）：普通会话、名册里的全局 Agent、去名册。
 * 选择记在 `draftAgentStore`，发送第一条消息时带 `agentId` 创建会话。`children` 是触发器（asChild）。
 */
function AgentMenu({ children }: { children: ReactNode }) {
  const roster = useRoster();
  const { selected } = useSelectedAgent();
  const selectedId = selected?.id ?? null;
  const choose = useChooseAgent();
  const hasLocal = useHasLocalAgentInLiveSpace();
  const { openRoster } = useSpaceNav();
  return (
    <Menu>
      <MenuTrigger asChild>{children}</MenuTrigger>
      <MenuContent className="max-h-[360px] w-[300px] overflow-y-auto">
        <MenuLabel>和谁开始</MenuLabel>
        <MenuItem role="menuitemradio" aria-checked={selectedId === null} textValue="普通会话" className="py-1" onSelect={() => choose(null)}>
          {/* 普通会话没有自己的标志：不放图标，留出头像那一列的宽度，名字和下面的 Agent 对齐。 */}
          <span aria-hidden="true" className="w-[22px] shrink-0" />
          <span className="min-w-0 flex-1 truncate">普通会话</span>
          {selectedId === null ? <Check className="shrink-0" size={14} aria-hidden="true" /> : null}
        </MenuItem>
        {roster.agents.map((agent) => isServerAgent(agent)
          ? <ServerAgentMenuRow key={agent.id} agent={agent} selected={selectedId === agent.id} onChoose={choose} />
          : <AgentMenuRow key={agent.id} agent={agent} selected={selectedId === agent.id} onChoose={choose} />)}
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
 * 新建页的标题块（界面规范第 3 节）：普通会话只有一句「想做点什么？」；选了 Agent 是头像、「和 {名字} 开始」、一句说明。
 * 标题是纯文字，换人用运行目标行的选择器。只在还没有真会话的新建页里显示；输入框占位用 `newSessionPlaceholder`。
 */
export function NewSessionHero({ className }: { className?: string }) {
  const { selected } = useSelectedAgent();
  return (
    <div className={cn("mx-auto flex w-full max-w-[560px] flex-col items-center gap-2 text-center", className)} data-new-session-hero>
      {selected ? <AgentAvatar id={selected.id} avatar={selected.avatar} size={48} /> : null}
      <h1 className="m-0 max-w-full truncate text-act-xl font-semibold text-text-main">
        {selected ? `和 ${selected.name} 开始` : "想做点什么？"}
      </h1>
      {selected?.description ? <p className="m-0 text-act-sm text-text-muted">{selected.description}</p> : null}
    </div>
  );
}

/** 运行目标行最前面的 Agent 选择器：16px 头像（普通会话不放图标）加名字，样式和行里的文字按钮一致。 */
export function NewSessionAgentChip() {
  const { selected } = useSelectedAgent();
  const name = selected ? selected.name : "普通会话";
  return (
    <AgentMenu>
      <PlainButton aria-label="选择和谁开始" className={cn(TEXT_BUTTON_CLASS, "text-text-main")}>
        {selected ? <AgentAvatar id={selected.id} avatar={selected.avatar} size={16} /> : null}
        <span className="min-w-0 truncate">{name}</span>
        <ChevronDown className="shrink-0 opacity-70" size={12} aria-hidden="true" />
      </PlainButton>
    </AgentMenu>
  );
}
