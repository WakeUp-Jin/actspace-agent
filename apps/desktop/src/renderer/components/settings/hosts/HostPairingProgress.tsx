import { Check, Circle, LoaderCircle, X } from "lucide-react";
import type { HostPairingProgress as Progress, HostPairingStage } from "@actspace/shared/host-protocol";
import { cn } from "../../ui/cn";

const STEPS: { stage: HostPairingStage; label: string; hint: string }[] = [
  { stage: "connect", label: "连上服务器", hint: "还在等服务器回应。请检查地址、网络和服务器是否运行；通过 SSH 隧道连接时，也请检查 SSH 配置和终端里的首次验证。" },
  { stage: "authenticate", label: "配对认证", hint: "还在等服务器完成配对。请检查服务器是否正常运行，以及配对码是否有效。" },
  { stage: "credentials", label: "保存到本机钥匙串", hint: "在等系统授权。macOS 可能弹出了钥匙串窗口（可能在别的窗口后面），点「允许」后会自动继续。其他系统请检查密钥环是否已解锁。" },
  { stage: "verify", label: "验证并保存连接", hint: "还在验证服务器并保存本机连接。请检查服务器是否仍在运行，以及本机存储是否可用。" },
];
export function HostPairingProgress({ progress, tickMs }: { progress: Progress; tickMs: number }) {
  const windows = /^Win/i.test(navigator.platform);
  const steps = windows ? STEPS.map(step => step.stage === "credentials"
    ? { ...step, label: "保存本机凭据", hint: "正在保存本机凭据。请检查本机存储是否可用。" }
    : step) : STEPS;
  // 兼容 Host 的旧超时提示，保留超时秒数和连接码状态。
  const error = windows && progress.stage === "credentials"
    ? progress.error?.replace(/系统钥匙串一直没有回应[^。]*。/, "保存本机凭据超时，请检查本机存储是否可用。")
    : progress.error;
  const current = steps.findIndex(step => step.stage === progress.stage);
  const waiting = progress.state === "running";
  return (
    <div className="space-y-3">
      <ol aria-label="连接步骤" className="space-y-2 text-act-sm">
        {steps.map((step, index) => {
          const done = index < current || progress.state === "completed";
          const running = index === current && waiting;
          const failed = index === current && (progress.state === "failed" || progress.state === "cancelled");
          const elapsed = (progress.elapsedMs[index] ?? 0) + (running ? tickMs : 0);
          const Icon = done ? Check : running ? LoaderCircle : failed ? X : Circle;
          const state = done ? "已完成" : running ? "进行中" : failed ? progress.state === "cancelled" ? "已取消" : "失败" : "等待中";
          return (
            <li key={step.stage} aria-label={`${step.label}：${state}`} aria-current={running ? "step" : undefined} className={cn("flex items-center gap-2", failed ? "text-on-danger" : running ? "text-text-main" : "text-text-muted")}>
              <Icon size={14} aria-hidden="true" className={cn("shrink-0", running && "animate-spin motion-reduce:animate-none")} />
              <span className="min-w-0 flex-1">{step.label}</span>
              {index <= current || done ? <span className="shrink-0 text-act-xs tabular-nums">{elapsed < 1000 ? `${(elapsed / 1000).toFixed(1)}s` : `${Math.floor(elapsed / 1000)}s`}</span> : null}
            </li>
          );
        })}
      </ol>
      {waiting && (progress.elapsedMs[current] ?? 0) + tickMs >= 8000 ? <p role="status" className="rounded-act-md bg-warning-soft px-3 py-2 text-act-sm text-on-warning">{steps[current]!.hint}</p> : null}
      {error ? <p role={progress.state === "failed" ? "alert" : "status"} className={cn("rounded-act-md px-3 py-2 text-act-sm", progress.state === "failed" ? "bg-danger-soft text-on-danger" : "bg-surface-subtle text-text-muted")}>{error}</p> : null}
    </div>
  );
}
