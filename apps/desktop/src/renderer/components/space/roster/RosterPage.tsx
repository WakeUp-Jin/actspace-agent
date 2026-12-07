import { useEffect, useRef, useState } from "react";
import { nextAgentAvatar, type AgentRecord, type UsableModelView } from "@actspace/shared";
import { modelsApi } from "../../../api/models";
import { useAgent, useRoster } from "../model/use-roster";
import { AgentDetailView } from "./AgentDetailView";
import { AgentFormDialog } from "./AgentFormDialog";
import { DeleteAgentDialog } from "./DeleteAgentDialog";
import { RosterList } from "./RosterList";
import { useToast } from "./use-toast";

export type RosterPageProps = {
  /** 正在看的 Agent；null 是名册列表。由导航持有，这样侧栏、别处的「去名册」都能直接打开某个 Agent。 */
  readonly agentId: string | null;
  readonly onSelectAgent: (agentId: string | null) => void;
  /** 在 Agent 下面新建会话；null 是普通会话。 */
  readonly onNewSession: (agentId: string | null) => void;
  readonly onOpenSession: (sessionId: string) => void;
  /** 进某个 Space；带 agentId 时顺带打开这个成员的标签。 */
  readonly onOpenSpace: (spaceId: string, agentId?: string) => void;
  /** 进 Harness 自进化页并筛到这个 Agent。 */
  readonly onOpenEvolution: (agentId: string) => void;
};

/** 名册页和详情（界面规范第 13 节）。数据实时：别处新建、改名、删除都会推过来。 */
export function RosterPage({ agentId, onSelectAgent, onNewSession, onOpenSession, onOpenSpace, onOpenEvolution }: RosterPageProps) {
  const roster = useRoster();
  const { notify, toastNode } = useToast();
  const [query, setQuery] = useState("");
  const [form, setForm] = useState<{ readonly agent?: AgentRecord } | null>(null);
  const [deleting, setDeleting] = useState<AgentRecord | null>(null);
  const [models, setModels] = useState<readonly UsableModelView[] | null>(null);
  const [freshId, setFreshId] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let alive = true;
    modelsApi.listUsable({ purpose: "chat" }).then(
      (result: { models: UsableModelView[] }) => { if (alive) setModels(result.models); },
      () => undefined,
    );
    return () => { alive = false; };
  }, []);

  // 新加入名册的卡片边框闪一下（1.8 秒）：第一次拿到现状不算，之后多出来的 id 才算。
  const knownIds = useRef<ReadonlySet<string> | null>(null);
  useEffect(() => {
    if (roster.status !== "ready") return;
    const ids = new Set(roster.agents.map((agent) => agent.id));
    const known = knownIds.current;
    knownIds.current = ids;
    if (!known) return;
    const added = roster.agents.find((agent) => !known.has(agent.id));
    if (added) setFreshId(added.id);
  }, [roster.status, roster.agents]);
  useEffect(() => {
    if (!freshId) return;
    const timer = window.setTimeout(() => setFreshId(null), 1800);
    return () => window.clearTimeout(timer);
  }, [freshId]);

  // 正在看的 Agent 被别处删掉：回名册，toast「这个 Agent 已被删除」。自己删的不走这里。
  const selfDeleted = useRef<string | null>(null);
  const looked = useAgent(agentId);
  useEffect(() => {
    if (!agentId || looked.status !== "missing") return;
    if (selfDeleted.current === agentId) { selfDeleted.current = null; return; }
    notify("这个 Agent 已被删除");
    onSelectAgent(null);
  }, [agentId, looked.status, notify, onSelectAgent]);

  const detailAgent = agentId && looked.status === "ready" ? looked.agent : null;

  return (
    <div className="h-full min-h-0 overflow-y-auto" data-roster-page>
      {agentId && detailAgent ? (
        <AgentDetailView
          agent={detailAgent}
          models={models}
          notify={notify}
          reloadKey={`${reloadKey}:${detailAgent.name}:${detailAgent.description}:${detailAgent.avatar}`}
          onBack={() => onSelectAgent(null)}
          onNewSession={() => onNewSession(detailAgent.id)}
          onEdit={() => setForm({ agent: detailAgent })}
          onDelete={() => setDeleting(detailAgent)}
          onOpenSession={onOpenSession}
          onOpenSpace={onOpenSpace}
          onOpenEvolution={() => onOpenEvolution(detailAgent.id)}
        />
      ) : agentId && looked.status === "loading" ? (
        <p role="status" className="px-[var(--conversation-inline-padding)] pt-8 text-act-sm text-text-faint">加载中…</p>
      ) : (
        <RosterList
          roster={roster}
          freshId={freshId}
          models={models}
          query={query}
          onQueryChange={setQuery}
          onOpen={onSelectAgent}
          onCreate={() => setForm({})}
          onRetry={roster.retry}
        />
      )}

      {form ? (
        <AgentFormDialog
          {...(form.agent ? { agent: form.agent } : { nextAvatar: nextAgentAvatar(roster.agents.map((agent) => agent.avatar)) })}
          notify={notify}
          onClose={() => setForm(null)}
          onSaved={() => { setForm(null); setReloadKey((value) => value + 1); }}
        />
      ) : null}
      {deleting ? (
        <DeleteAgentDialog
          agent={deleting}
          onClose={() => setDeleting(null)}
          onDeleted={() => {
            selfDeleted.current = deleting.id;
            setDeleting(null);
            notify("已从名册删除");
            onSelectAgent(null);
          }}
        />
      ) : null}
      {toastNode}
    </div>
  );
}
