import { useEffect, useState } from "react";
import { ChevronLeft, ChevronRight, LayoutGrid, MessageSquare, Pencil, Sparkles, SquarePen } from "lucide-react";
import type { AgentDetail, AgentRecord, SpaceSummary, UsableModelView } from "@actspace/shared";
import { getAgentDetail } from "../../../api/agents";
import { listSpaces } from "../../../api/spaces";
import { useAsyncLoad } from "../../../hooks/use-async-load";
import { Button } from "../../ui/Button";
import { PlainButton } from "../../ui/PlainButton";
import { AgentAvatar, SpaceAvatar } from "../avatar/AgentAvatar";
import { useEngineStatus } from "../model/use-engine";
import { EngineConfig } from "./EngineConfig";
import { LoadFailure, LoadingNote } from "./LoadNotice";
import { useSpaceNav } from "../nav/space-nav-context";
import { ServerTag } from "./ServerTag";
import { TemporaryTag } from "./TemporaryTag";
import { modelLabelOf } from "./agent-model-options";
import { engineOfAgent, unavailableText } from "./engine-agent";
import { SpaceTime } from "../SpaceTime";
import { isServerAgent, serverModelText, useServerAgentView } from "./server-agent";
import { cn } from "../../ui/cn";

const CHIP_CLASS = "inline-flex h-5 items-center whitespace-nowrap rounded-act-xs bg-surface-subtle px-1.75 text-act-xs text-text-muted";
const PANEL_CLASS = "divide-y divide-line/60 overflow-hidden rounded-act-group border border-line bg-surface";
const ROW_CLASS = "flex min-h-[44px] items-center gap-3 px-3.5 py-2";

function Section({ title, aside, children }: { title: string; aside?: string; children: React.ReactNode }) {
  return (
    <section className="mt-6 flex min-w-0 flex-col gap-2">
      <h3 className="m-0 flex items-baseline gap-1.5 text-act-sm font-semibold text-text-main">
        {title}
        {aside ? <small className="text-act-xs font-normal text-text-faint">{aside}</small> : null}
      </h3>
      {children}
    </section>
  );
}

function KeyValue({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <>
      <span className="text-act-xs text-text-faint">{label}</span>
      <span className="min-w-0 text-act-sm text-text-main">{children}</span>
    </>
  );
}

/** 服务器 Agent 的两行信息（界面规范第 23 节）：角色、模型（手没有这一行），模型行尾「去设置」打开 设置 › Agent 服务器 并展开这台。 */
function ServerNewSessionButton({ agent, onClick }: { agent: AgentRecord; onClick: () => void }) {
  const view = useServerAgentView(agent);
  return <Button variant="primary" size="md" disabled={view.role === "hand" || view.state === "removed"} onClick={onClick}><SquarePen size={13} aria-hidden="true" />在它下面新建会话</Button>;
}

function ServerFacts({ agent }: { agent: AgentRecord }) {
  const view = useServerAgentView(agent);
  const { openHostSettings } = useSpaceNav();
  return (
    <div className={PANEL_CLASS} data-server-facts>
      <div className={ROW_CLASS}>
        <span className="flex-1 text-act-sm text-text-main">角色</span>
        <span className="text-act-sm text-text-muted">{view.role === "hand" ? "手" : "Agent"}</span>
      </div>
      {view.role === "hand" ? null : (
        <div className={ROW_CLASS}>
          <span className="flex-1 text-act-sm text-text-main">模型</span>
          <span className="text-act-sm text-text-muted">{serverModelText(view)}</span>
          <Button variant="ghost" size="xs" onClick={() => openHostSettings(view.hostId)}>去设置</Button>
        </div>
      )}
    </div>
  );
}

/** 详情页（界面规范第 13 节）。读不到时给「返回名册」。 */
export function AgentDetailView({ agent, models, reloadKey, notify, onBack, onNewSession, onEdit, onDelete, onOpenSession, onOpenSpace, onOpenEvolution }: {
  agent: AgentRecord;
  models: readonly UsableModelView[] | null;
  /** 改了名字、模型等之后换一个值，详情就重读。 */
  reloadKey: unknown;
  notify: (text: string) => void;
  onBack: () => void;
  onNewSession: () => void;
  onEdit: () => void;
  onDelete: () => void;
  onOpenSession: (sessionId: string) => void;
  /** 进某个 Space；带 agentId 时顺带打开这个成员的标签。 */
  onOpenSpace: (spaceId: string, agentId?: string) => void;
  onOpenEvolution: () => void;
}) {
  const { state, reload } = useAsyncLoad(() => getAgentDetail(agent.id), [agent.id, reloadKey]);
  // 外部引擎 Agent：本机没装时标「不可用」；它不能改名、改说明、删除，所以没有「编辑」「删除」。
  const engine = engineOfAgent(agent);
  const engineStatus = useEngineStatus(engine);
  const unavailable = engine !== undefined && engineStatus.status === "ready" && !engineStatus.available;
  // 服务器 Agent：不能改、不能删，名字旁标「服务器」，手不能在它下面新建会话。
  const server = isServerAgent(agent);
  // Space 是否已归档：详情只给 Space 名，归档与否从列表取；取不到不影响页面，只是不写「已归档」。
  const [spaces, setSpaces] = useState<ReadonlyMap<string, SpaceSummary>>(new Map());
  useEffect(() => {
    let alive = true;
    listSpaces().then(
      (list) => { if (alive) setSpaces(new Map(list.map((space) => [space.id, space]))); },
      () => undefined,
    );
    return () => { alive = false; };
  }, [reloadKey]);

  return (
    <div className="mx-auto w-full max-w-[760px] px-[var(--conversation-inline-padding)] pb-12 pt-6">
      <Button variant="ghost" size="sm" onClick={onBack} className="-ml-2"><ChevronLeft size={13} aria-hidden="true" />名册</Button>
      <div className="mt-2 flex flex-wrap items-center gap-x-3.5 gap-y-3">
        <AgentAvatar id={agent.id} avatar={agent.avatar} size={56} off={unavailable} />
        <div className="min-w-0 flex-1 basis-[200px]">
          <h1 className="m-0 flex min-w-0 items-center gap-2 text-act-xl font-semibold text-text-main">
            <span className="min-w-0 truncate">{agent.name}</span>
            {engine ? <TemporaryTag /> : null}
            {server ? <ServerTag /> : null}
          </h1>
          {server ? null : engine ? (
            unavailable ? <p className="mt-0.5 text-act-sm leading-relaxed text-warning"><span title={unavailableText(engine, engineStatus.status === "ready" ? engineStatus.reason : undefined)}>不可用</span></p> : null
          ) : (
            <p className="mt-0.5 text-act-sm leading-relaxed text-text-muted">{agent.description || "还没写擅长什么。"}</p>
          )}
        </div>
        <div className="flex flex-wrap gap-2">
          {server ? (
            <ServerNewSessionButton agent={agent} onClick={onNewSession} />
          ) : (
            <Button variant="primary" size="md" disabled={unavailable} title={unavailable && engine ? unavailableText(engine, engineStatus.status === "ready" ? engineStatus.reason : undefined) : undefined} onClick={onNewSession}><SquarePen size={13} aria-hidden="true" />在它下面新建会话</Button>
          )}
          {engine || server ? null : (
            <>
              <Button variant="secondary" size="md" onClick={onEdit}><Pencil size={13} aria-hidden="true" />编辑</Button>
              <Button variant="danger" size="md" onClick={onDelete}>删除</Button>
            </>
          )}
        </div>
      </div>

      {state.status === "loading" ? <LoadingNote className="mt-6" /> : null}
      {state.status === "error" ? <LoadFailure className="mt-6" message={state.message} onRetry={reload} extra={<Button variant="ghost" size="xs" onClick={onBack}>返回名册</Button>} /> : null}
      {state.status === "ready" && state.value === null ? (
        <p className="mt-6 text-act-sm text-text-muted">读不到这个 Agent。 <Button variant="ghost" size="xs" onClick={onBack}>返回名册</Button></p>
      ) : null}
      {state.status === "ready" && state.value ? (
        <DetailBody agent={agent} detail={state.value} models={models} spaces={spaces} engineAvailable={!unavailable} notify={notify} onOpenSession={onOpenSession} onOpenSpace={onOpenSpace} onOpenEvolution={onOpenEvolution} />
      ) : null}
    </div>
  );
}

function DetailBody({ agent, detail, models, spaces, engineAvailable, notify, onOpenSession, onOpenSpace, onOpenEvolution }: {
  agent: AgentRecord;
  detail: AgentDetail;
  models: readonly UsableModelView[] | null;
  spaces: ReadonlyMap<string, SpaceSummary>;
  engineAvailable: boolean;
  notify: (text: string) => void;
  onOpenSession: (sessionId: string) => void;
  /** 进某个 Space；带 agentId 时顺带打开这个成员的标签。 */
  onOpenSpace: (spaceId: string, agentId?: string) => void;
  onOpenEvolution: () => void;
}) {
  const memberships = new Map(detail.spaces.map((space) => [space.spaceId, space]));
  const spaceList = [...memberships.values()].filter((space, index, all) => all.findIndex((other) => other.spaceId === space.spaceId) === index);
  const records = detail.recentSessions;
  const engine = engineOfAgent(agent);
  return (
    <>
      {isServerAgent(agent) ? (
        <div className="mt-6"><ServerFacts agent={agent} /></div>
      ) : (
      <Section title="配置">
        {engine ? (
          <div className={PANEL_CLASS}>
            <EngineConfig agent={agent} engine={engine} available={engineAvailable} notify={notify} />
          </div>
        ) : (
        <div className={PANEL_CLASS}>
          <div className="grid grid-cols-[88px_minmax(0,1fr)] items-baseline gap-x-3 gap-y-2 px-3.5 py-3">
            <KeyValue label="模型">{modelLabelOf(agent.model, models)}</KeyValue>
            <KeyValue label="插件包">
              {detail.config.bundles.length ? <span className="flex flex-wrap gap-1.5">{detail.config.bundles.map((name) => <span key={name} className={CHIP_CLASS}>{name}</span>)}</span> : <span className="text-text-faint">没有</span>}
            </KeyValue>
            <KeyValue label="context 文件">
              {detail.config.contextFiles.length ? <span className="flex flex-wrap gap-1.5">{detail.config.contextFiles.map((name) => <code key={name} className={cn(CHIP_CLASS, "font-mono")}>{name}</code>)}</span> : <span className="text-text-faint">没有</span>}
            </KeyValue>
          </div>
          <div className="flex flex-wrap items-center gap-2 px-3.5 py-2.5 text-act-xs text-text-muted">
            <Sparkles size={13} aria-hidden="true" className="shrink-0 text-text-faint" />
            <span>由 Harness 自进化改，这里只看。</span>
            <Button variant="ghost" size="xs" onClick={onOpenEvolution}>看它的修改</Button>
          </div>
        </div>
        )}
      </Section>
      )}

      <Section title="名下的记录" aside={`${records.length} 条`}>
        <div className={PANEL_CLASS}>
          {records.length === 0 ? <p className={cn(ROW_CLASS, "text-act-xs text-text-faint")}>还没有记录。</p> : null}
          {records.map((record) => {
            const space = record.spaceId ? memberships.get(record.spaceId) : undefined;
            const summary = record.spaceId ? spaces.get(record.spaceId) : undefined;
            const isWork = record.spaceId !== undefined;
            const title = record.title?.trim() || (isWork ? `${space?.spaceName ?? "Space"} 的工作记录` : "一对一会话");
            const note = isWork ? `工作记录 · ${summary?.archivedAt ? "已归档" : space?.spaceName ?? "Space"}` : <>一对一会话 · <SpaceTime at={record.updatedAt} /></>;
            return (
              <PlainButton
                key={record.sessionId}
                className={cn(ROW_CLASS, "w-full transition-colors hover:bg-hover-overlay")}
                onClick={() => (record.spaceId ? onOpenSpace(record.spaceId, agent.id) : onOpenSession(record.sessionId))}
              >
                <span className="flex shrink-0 text-text-muted">{isWork ? <LayoutGrid size={14} aria-hidden="true" /> : <MessageSquare size={14} aria-hidden="true" />}</span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-act-sm font-medium text-text-main">{title}</span>
                  <span className="block truncate text-act-xs text-text-muted">{note}</span>
                </span>
                <ChevronRight size={13} aria-hidden="true" className="shrink-0 text-text-faint" />
              </PlainButton>
            );
          })}
        </div>
      </Section>

      <Section title="在哪些 Space 里">
        {spaceList.length === 0 ? (
          <p className="text-act-xs text-text-faint">还没拉进任何 Space。</p>
        ) : (
          <div className="flex flex-wrap gap-2">
            {spaceList.map((space) => (
              <Button key={space.spaceId} variant="secondary" size="sm" onClick={() => onOpenSpace(space.spaceId)}>
                {spaces.get(space.spaceId) ? <SpaceAvatar avatar={spaces.get(space.spaceId)?.avatar ?? 0} size={16} /> : null}
                {space.spaceName}
              </Button>
            ))}
          </div>
        )}
      </Section>
    </>
  );
}
