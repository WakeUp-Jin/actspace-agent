/** Explicit visual fixture for the Space V1 surfaces outside the Space workbench (roster, new-session picker, banner, evolution filter, source accounts). Never imported by the application entry point. */
import { useState } from "react";
import { createRoot } from "react-dom/client";
import type { AgentRecord } from "@actspace/shared";
import { AgentRowMarker, AgentRowName } from "../../components/sidebar/AgentRowMarker";
import { RosterEntry } from "../../components/sidebar/RosterEntry";
import { HarnessEvolutionPage } from "../../components/harness-evolution/HarnessEvolutionPage";
import { SourceAccountsPage } from "../../components/settings/source-accounts/SourceAccountsPage";
import { AgentSessionBanner } from "../../components/space/roster/AgentSessionBanner";
import { GrownAgentCard } from "../../components/space/roster/GrownAgentCard";
import { NewSessionAgentPicker } from "../../components/space/roster/NewSessionAgentPicker";
import { RosterPage } from "../../components/space/roster/RosterPage";
import { TooltipProvider } from "../../components/ui/Tooltip";
import { mockHarnessEvolution } from "../../mock/harness-evolution-fixture";
import "../../styles/index.css";
import { setupBridge, type BridgeOverrides } from "../helpers/bridge";
import { TestSidebar } from "../helpers/workbench";

const query = new URLSearchParams(location.search);
document.documentElement.dataset.theme = query.get("theme") ?? "light";
const view = query.get("view") ?? "roster";

const LOCAL: AgentRecord = {
  schemaVersion: 1, id: "agt_grown", name: "测试补全", description: "你反复让它补测试，它长成了一个会先读已有测试风格的 Agent。", avatar: 4, model: null,
  scope: { session: "sess-grow" }, origin: "evolved", createdAt: "2026-12-04T09:00:00.000Z",
};

const base = mockHarnessEvolution({
  edits: [
    { id: "base-1", title: "压缩前先提醒你", reason: "压缩总是在你刚发出消息的时候发生。", status: "pending-review", kinds: ["context"] },
    { id: "fe-1", title: "组件文件名统一小写", reason: "仓库里大小写混用，Agent 每次都要多问一次。", status: "pending-review", agentId: "agt_fe", agentName: "前端 Agent", kinds: ["context"] },
    { id: "grow-1", title: "把「补测试」长成一个 Agent", reason: "你在这条会话里反复让它补测试。", status: "pending-review", createsAgent: true, kinds: ["context"] },
    { id: "local-1", title: "局部：文档整理的措辞", reason: "文档里的语气不统一。", status: "pending-review", agentId: "agt_doc", agentName: "文档整理", kinds: ["context"] },
  ],
  history: [{ id: "h-fe", title: "前端：已批准的旧修改", at: new Date().toISOString(), result: "applied", source: { kind: "harness-engineer" }, agentId: "agt_fe" }],
});

const DOC: AgentRecord = { schemaVersion: 1, id: "agt_doc", name: "文档整理", description: "把结论整理成能直接发布的文档。", avatar: 4, model: null, scope: { space: "spc_checkout" }, origin: "coordinator", createdAt: "2026-12-01T09:00:00.000Z" };
const overrides: BridgeOverrides = {
  ...base,
  "agents.get": (agentId: string) => Promise.resolve({ ok: true, value: agentId === LOCAL.id ? LOCAL : agentId === DOC.id ? DOC : null }),
};
setupBridge(overrides, "space");

function Frame({ width, children, sidebar = false }: { width?: number; children: React.ReactNode; sidebar?: boolean }) {
  return <div style={{ width, height: "100vh" }} className={sidebar ? "bg-sidebar p-3" : "bg-app-bg"}>{children}</div>;
}

function RosterView() {
  const [agentId, setAgentId] = useState<string | null>(query.get("agent"));
  return (
    <Frame>
      <div className="h-full overflow-y-auto">
        <RosterPage agentId={agentId} onSelectAgent={setAgentId} onNewSession={() => undefined} onOpenSession={() => undefined} onOpenSpace={() => undefined} onOpenEvolution={() => undefined} />
      </div>
    </Frame>
  );
}

function SidebarView() {
  const row = "grid min-h-8 grid-cols-[16px_minmax(0,1fr)_auto] items-center gap-1.5 rounded-act-md px-2 text-act-sm text-text-main";
  const nameClass = "max-w-[34%] flex-none overflow-hidden text-ellipsis whitespace-nowrap text-act-xxs text-text-muted";
  const entry = "flex min-h-[34px] min-w-0 items-center gap-2.5 rounded-act-md px-2.5 text-act-sm font-medium text-text-muted";
  return (
    <Frame width={260} sidebar>
      <RosterEntry className={entry} labelClassName="min-w-0 flex-1 text-left" countClassName="text-act-xs text-text-faint" active={false} onOpen={() => undefined} />
      <div className="mt-3 flex flex-col gap-px">
        {([["agt_fe", "running", "修一下结算页对齐"], ["agt_te", "waiting_approval", "补支付回调的测试"], ["agt_be", "failed", "迁移订单表"], ["agt_rv", "unread", "审查这个 diff"], ["agt_grown", "idle", "局部：只属于这条会话"], ["agt_gone", "idle", "旧的会话"]] as const).map(([id, status, title]) => (
          <div key={id} className={row}>
            <AgentRowMarker agentId={id} status={status} />
            <span className="flex min-w-0 items-center gap-1.5"><span className="truncate">{title}</span><AgentRowName agentId={id} className={nameClass} /></span>
            <span className="text-act-xs text-text-faint">3小时</span>
          </div>
        ))}
      </div>
    </Frame>
  );
}

function RealSidebar() {
  const now = new Date().toISOString();
  const item = (id: string, title: string, extra: object = {}) => ({ id, title, workspaceRoot: "/w/alpha", updatedAt: now, agentRunCount: 1, ...extra });
  return (
    <div style={{ width: 260, height: "100vh" }}>
      <TestSidebar
        sessions={[item("s1", "修一下结算页对齐", { ownerAgentId: "agt_fe" }), item("s2", "补支付回调的测试", { ownerAgentId: "agt_te" }), item("s3", "旧的会话", { ownerAgentId: "agt_gone" }), item("s4", "普通会话一条")] as never}
        workspaces={[{ id: "ws-a", kind: "folder", label: "alpha", path: "/w/alpha", order: 0, createdAt: now, updatedAt: now }] as never}
        activeSessionId="s1"
        mode="expanded"
        view="chat"
      />
    </div>
  );
}

function Preview() {
  switch (view) {
    case "roster": return <RosterView />;
    case "picker": return <Frame><div className="mx-auto max-w-[760px] px-6 pt-16"><NewSessionAgentPicker /></div></Frame>;
    case "banner": return <Frame><AgentSessionBanner sessionId="sess-grow" agentId="agt_grown" onOpenRoster={() => undefined} /><div className="mx-auto max-w-[720px] px-6 pt-6"><GrownAgentCard sessionId="sess-grow" onOpenRoster={() => undefined} /></div></Frame>;
    case "evolution": return <Frame><HarnessEvolutionPage initialAgentId={query.get("agent") ?? undefined} /></Frame>;
    case "source": return <Frame><div className="h-full overflow-y-auto"><div className="mx-auto max-w-[720px] px-8 pt-10"><SourceAccountsPage /></div></div></Frame>;
    case "sidebar": return <SidebarView />;
    case "sidebar-real": return <RealSidebar />;
    default: return <p>unknown view</p>;
  }
}

createRoot(document.getElementById("root")!).render(<TooltipProvider><Preview /></TooltipProvider>);
