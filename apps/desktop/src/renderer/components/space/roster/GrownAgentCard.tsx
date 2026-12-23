import { useState } from "react";
import { Check, Sparkles } from "lucide-react";
import type { AgentRecord } from "@actspace/shared";
import { Button } from "../../ui/Button";
import { cn } from "../../ui/cn";
import { KeepAgentDialog } from "./KeepAgentDialog";
import { useGrownAgent } from "./use-grown-agent";

const DECLINED_KEY = "actspace.grown-agent-card.declined";

function readDeclined(): ReadonlySet<string> {
  try {
    const raw = window.localStorage.getItem(DECLINED_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return new Set(Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : []);
  } catch {
    return new Set();
  }
}

function rememberDeclined(agentId: string): void {
  try {
    window.localStorage.setItem(DECLINED_KEY, JSON.stringify([...readDeclined(), agentId]));
  } catch {
    // 读写不了就只在这次打开里记着：卡片状态存在组件里。
  }
}

/**
 * 时间线里的「这条会话长成了一个 Agent」卡（界面规范第 14 节）。数据来自 `useGrownAgent(sessionId)`：
 * 名册事件里出现来源为「自进化」、范围为这条会话的新 Agent 时出现。
 * 待处理：「不用」「留下」；留下后写「「X」留下了」加「去名册」；不用写「没有留下，这条会话保持原样。」。
 * 一句话说明取 Agent 的 `description`（自进化批准时写进去的修改目的）。
 */
export function GrownAgentCard({ sessionId, onOpenRoster, className }: {
  sessionId: string;
  onOpenRoster: (agentId: string) => void;
  className?: string;
}) {
  const grown = useGrownAgent(sessionId);
  const [declined, setDeclined] = useState<ReadonlySet<string>>(readDeclined);
  const [keeping, setKeeping] = useState<AgentRecord | null>(null);
  if (!grown) return null;
  const kept = grown.scope === "global";

  if (declined.has(grown.id) && !kept) {
    return <p className={cn("rounded-act-md border border-line bg-surface-subtle px-3 py-2 text-act-sm text-text-muted", className)}>没有留下，这条会话保持原样。</p>;
  }
  return (
    <div className={cn("flex gap-3 rounded-act-lg border border-line bg-surface px-3 py-2.5", className)} data-grown-agent-card={grown.id}>
      <span aria-hidden="true" className={cn("mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-act-sm", kept ? "bg-operational-soft text-operational" : "bg-info-soft text-info")}>
        {kept ? <Check size={14} /> : <Sparkles size={14} />}
      </span>
      <div className="min-w-0 flex-1">
        {kept ? (
          <>
            <p className="m-0 text-act-sm font-semibold text-text-main">{`「${grown.name}」留下了`}</p>
            <p className="mt-0.5 text-act-sm leading-relaxed text-text-muted">它在名册里了，以后可以直接找它。</p>
            <div className="mt-2 flex justify-end"><Button variant="ghost" size="sm" onClick={() => onOpenRoster(grown.id)}>去名册</Button></div>
          </>
        ) : (
          <>
            <p className="m-0 text-act-sm font-semibold text-text-main">这条会话长成了一个 Agent</p>
            <p className="mt-0.5 text-act-sm leading-relaxed text-text-muted">{`一次自进化被批准了：${grown.description || grown.name}。要不要把它留下，成为名册里的一员？`}</p>
            <div className="mt-2 flex justify-end gap-2">
              <Button variant="ghost" size="sm" onClick={() => { rememberDeclined(grown.id); setDeclined(readDeclined()); }}>不用</Button>
              <Button variant="primary" size="sm" onClick={() => setKeeping(grown)}>留下</Button>
            </div>
          </>
        )}
      </div>
      {keeping ? <KeepAgentDialog agent={keeping} onClose={() => setKeeping(null)} /> : null}
    </div>
  );
}
