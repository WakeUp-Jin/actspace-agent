import type { ComputerUseApplicationRequest, ComputerUseApplicationRequestInput, ComputerUseDecideApplicationInput } from "@actspace/shared";
import { Monitor, Shield } from "lucide-react";
import { useContext, useEffect, useState } from "react";
import { computerUseApi } from "../../api/computer-use";
import { ActiveSessionContext } from "../../session/active-session-context";
import { useRunTargetContext } from "../../target/run-target-context";
import { Button } from "../ui/Button";
import { cn } from "../ui/cn";
import { Select } from "../ui/Select";
import { ApprovalCard } from "./ApprovalParts";

type Decision = ComputerUseDecideApplicationInput["decision"];
type Request = ComputerUseApplicationRequest | "loading" | "failed" | "expired" | "sent";

const actionLabels = { click: "点击", drag: "拖动", scroll: "滚动", type: "输入文字", key: "按键" } as const;

// Only a multi-window choice exposes titles.
function available(details: ComputerUseApplicationRequest | null): details is ComputerUseApplicationRequest {
  if (!details || typeof details.name !== "string" || !details.name.trim() || typeof details.purpose !== "string" ||
      !details.purpose.trim() || typeof details.alreadyAllowed !== "boolean" || !Array.isArray(details.windows)) return false;
  const { windows, needsOpen, openAndControl, afterOpen, direct } = details;
  if (direct !== undefined) return !!direct && typeof direct.action === "string" && Object.hasOwn(actionLabels, direct.action) &&
    typeof direct.canGuide === "boolean" && (!direct.canGuide || direct.action === "click") &&
    details.alreadyAllowed && !windows.length && needsOpen === undefined && openAndControl === undefined && afterOpen === undefined;
  if (openAndControl !== undefined && (openAndControl !== true || needsOpen !== true)) return false;
  if (afterOpen !== undefined && (afterOpen !== true || needsOpen !== undefined)) return false;
  if (needsOpen !== undefined) return needsOpen === true && !details.alreadyAllowed && windows.length === 0;
  return windows.length === 0 ? !details.alreadyAllowed || afterOpen === true :
    windows.length >= 2 && windows.length <= 32 && windows.every(label => typeof label === "string" && label.trim());
}

export function ComputerUseApproval({ requestId, className }: { requestId?: string; className?: string }) {
  const sessionId = useContext(ActiveSessionContext)?.sessionId;
  const { target } = useRunTargetContext();
  if (target.kind !== "local" || target.harnessRun || !sessionId || !requestId) {
    return <div role="alert" className="text-act-sm text-on-warning">请在发起操控的本机会话中处理请求。</div>;
  }
  // The candidate list and selection belong to one live request. Never reuse either on a session switch.
  return <ApplicationRequest key={JSON.stringify([sessionId, requestId])} sessionId={sessionId} requestId={requestId} className={className} />;
}

function ApplicationRequest({ sessionId, requestId, className }: ComputerUseApplicationRequestInput & { className?: string }) {
  const [request, setRequest] = useState<Request>("loading");
  const [selected, setSelected] = useState("");
  const [submitting, setSubmitting] = useState<Decision>();
  const loading = request === "loading";
  useEffect(() => {
    if (!loading) return;
    let active = true;
    async function load() {
      try {
        const details = await computerUseApi.applicationRequest({ sessionId, requestId });
        if (active) setRequest(available(details) ? details : "expired");
      } catch {
        if (active) setRequest("failed");
      }
    }
    void load();
    return () => { active = false; };
  }, [sessionId, requestId, loading]);

  if (request === "loading" || request === "sent") {
    return <div role="status" className="text-act-sm text-text-muted">{loading ? "正在读取操控请求…" : "已提交决定"}</div>;
  }
  if (request === "failed" || request === "expired") {
    return <div role="alert" className="flex items-center gap-2 text-act-sm text-on-warning">
      {request === "expired" ? "操控请求已失效或不属于本机。" : <>
        无法确认操控请求。
        <Button size="xs" onClick={() => setRequest("loading")}>重试</Button>
      </>}
    </div>;
  }

  const { name, purpose, windows, alreadyAllowed, needsOpen, openAndControl, direct } = request;
  const openOnly = needsOpen && !openAndControl;
  const multiple = windows.length > 1;
  const chooseFirst = multiple && !selected;
  const app = <bdi>{name}</bdi>;
  const device = direct?.action === "type" || direct?.action === "key" ? "系统键盘" : "系统鼠标";
  const question = direct ? <>允许 Agent 使用{device}在「{app}」中{actionLabels[direct.action]}吗？</>
    : openOnly ? <>要打开「{app}」吗？</>
    : openAndControl ? <>允许 Agent 打开并操控「{app}」吗？</>
    : !alreadyAllowed ? <>允许 Agent 操控「{app}」吗？</>
    : multiple ? <>要操控「{app}」的哪个窗口？</>
    : <>已打开「{app}」，继续独立操控吗？</>;
  async function decide(decision: Decision) {
    if (submitting || (decision !== "deny" && chooseFirst)) return;
    setSubmitting(decision);
    try {
      const result = await computerUseApi.decideApplication({
        sessionId, requestId, decision,
        ...(decision !== "deny" && multiple ? { windowIndex: Number(selected) } : {}),
      });
      setRequest(result.ok ? "sent" : "failed");
    } catch {
      // The Host may already have revoked the request. A retry reloads it without resending the decision.
      setRequest("failed");
    } finally {
      setSelected("");
      setSubmitting(undefined);
    }
  }

  return (
    <ApprovalCard
      className={cn("[&_.approval-target]:ml-auto", className)}
      divided
      icon={<Monitor size={14} />}
      verb="操控电脑"
      target={<span className="text-act-xs">{direct ? "单次直接操控" : "独立操控"}</span>}
      footerMeta={<>
        <Shield size={14} aria-hidden="true" className="shrink-0" />
        <span className="max-w-lg whitespace-normal text-act-xs leading-normal">
          {direct ? "可能会切到目标应用。仅允许这一次操作，移动鼠标或按键即可中止。" : openOnly ? "这次只打开应用。请回到 ActSpace 确认是否允许操控。" : <>
            {alreadyAllowed ? null : "允许后，本机所有会话和工作区均可打开并操控此应用，直到你重置授权。"}
            截图随会话保存在本机，用于推理的截图会发给当前模型服务。
          </>}
        </span>
      </>}
      actions={<>
        <Button variant="ghost" size="xs" shape="pill" disabled={!!submitting} busy={submitting === "deny"} onClick={() => void decide("deny")}>拒绝</Button>
        {direct?.canGuide ? <Button variant="tonal" size="xs" shape="pill" disabled={!!submitting} busy={submitting === "guide"}
          onClick={() => void decide("guide")}>只指给我看</Button> : null}
        <Button variant="accent" size="xs" shape="pill" disabled={!!submitting || chooseFirst} busy={!!submitting && submitting !== "deny" && submitting !== "guide"}
          onClick={() => void decide(direct ? "direct-once" : openOnly ? "open" : alreadyAllowed ? "choose" : "always")}>
          {direct ? "允许这一次" : openOnly ? "打开应用" : openAndControl ? "始终允许并打开" : alreadyAllowed ? "继续" : "始终允许"}
        </Button>
      </>}
    >
      <div className="grid min-w-0 gap-1 px-3 pt-3 pb-1 text-act-md leading-relaxed [overflow-wrap:anywhere]">
        <p className="font-semibold text-text-main">{question}</p>
        <p className="text-text-muted" dir="auto">{purpose}</p>
        {multiple ? (
          <div className="mt-1 grid min-w-0 gap-1">
            <span className="text-act-sm text-text-muted">先最小化此应用的其他窗口，再选择保留的窗口。</span>
            <Select ariaLabel="目标窗口" placeholder="请选择窗口" value={selected} disabled={!!submitting}
              className="min-w-0 max-w-sm flex-1" contentClassName="w-(--radix-select-trigger-width)" wrapOptions
              options={windows.map((label, index) => ({ value: String(index), label }))} onValueChange={setSelected} />
          </div>
        ) : null}
      </div>
    </ApprovalCard>
  );
}
