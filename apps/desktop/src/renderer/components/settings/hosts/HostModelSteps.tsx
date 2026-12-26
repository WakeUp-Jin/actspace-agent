import { Check, Circle, LoaderCircle, X } from "lucide-react";
import type { HostModelProgress, HostModelStage } from "@actspace/shared";
import { cn } from "../../ui/cn";

const STEPS: { stage: HostModelStage; label: string }[] = [
  { stage: "write", label: "写入配置" },
  { stage: "restart", label: "重启服务" },
  { stage: "reconnect", label: "重新连接" },
];

/** 三步进度：每步完成 / 进行 / 失败和耗时，样子沿用配对进度。 */
export function HostModelSteps({ progress, tickMs }: { progress: HostModelProgress; tickMs: number }) {
  const current = STEPS.findIndex(step => step.stage === progress.stage);
  const running = progress.state === "running";
  const stopped = progress.state === "failed" || progress.state === "manual";
  return (
    <ol aria-label="修改步骤" className="max-w-72 space-y-2 text-act-sm">
      {STEPS.map((step, index) => {
        const done = index < current || progress.state === "completed";
        const active = index === current && running;
        const failed = index === current && stopped;
        const elapsed = (progress.elapsedMs[index] ?? 0) + (active ? tickMs : 0);
        const Icon = done ? Check : active ? LoaderCircle : failed ? X : Circle;
        const state = done ? "已完成" : active ? "进行中" : failed ? "失败" : "等待中";
        return (
          <li key={step.stage} aria-label={`${step.label}：${state}`} aria-current={active ? "step" : undefined} className={cn("flex items-center gap-2", failed ? "text-on-danger" : active ? "text-text-main" : "text-text-muted")}>
            <Icon size={14} aria-hidden="true" className={cn("shrink-0", active && "animate-spin motion-reduce:animate-none")} />
            <span className="min-w-0 flex-1">{step.label}</span>
            {index <= current || done ? <span className="shrink-0 text-act-xs tabular-nums">{elapsed < 1000 ? `${(elapsed / 1000).toFixed(1)}s` : `${Math.floor(elapsed / 1000)}s`}</span> : null}
          </li>
        );
      })}
    </ol>
  );
}
