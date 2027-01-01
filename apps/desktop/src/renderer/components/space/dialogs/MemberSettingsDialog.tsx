import { useState } from "react";
import type { AgentDetail, AgentEngine, AgentEngineModel, AgentModelRef, SpaceMemberView } from "@actspace/shared";
import { getAgentDetail, updateAgent } from "../../../api/agents";
import { describeFailure, useAsyncLoad } from "../../../hooks/use-async-load";
import { Button } from "../../ui/Button";
import { Select } from "../../ui/Select";
import { Dialog, DialogContent, DialogFooter, DialogTitle } from "../../ui/Dialog";
import { AgentAvatar } from "../avatar/AgentAvatar";
import { FormError, FormField } from "../roster/FormField";
import { LoadFailure, LoadingNote } from "../roster/LoadNotice";
import { EngineListFailure, useEngineModelPicker } from "../roster/EngineConfig";
import { ENGINE_META, engineOfAgentId } from "../roster/engine-agent";
import { ServerTag } from "../roster/ServerTag";
import { TemporaryTag } from "../roster/TemporaryTag";
import { serverModeOf, serverModelText, useServerMemberView } from "../roster/server-agent";
import { useSpaceNav } from "../nav/space-nav-context";
import { useEngineStatus } from "../model/use-engine";
import { notifySpace } from "../toast/space-toast";
import { AgentModelSelect } from "./AgentModelSelect";
import { DIALOG_TITLE_CLASS, guardedOpenChange } from "./dialog-parts";

const CHIP_CLASS = "inline-flex min-h-5 min-w-0 max-w-full items-center rounded-act-xs bg-surface-subtle px-2 py-0.5 text-act-xs leading-4 break-all text-text-muted";

function sameModel(a: AgentModelRef | null, b: AgentModelRef | null): boolean {
  if (a === null || b === null) return a === b;
  return a.model === b.model && (a.connectionId ?? "") === (b.connectionId ?? "") && a.thinking === b.thinking;
}

function sameEngineModel(a: AgentEngineModel | undefined, b: AgentEngineModel | undefined): boolean {
  return (a?.model ?? "") === (b?.model ?? "") && (a?.effort ?? "") === (b?.effort ?? "");
}

/** 外部引擎 Agent 的模型和推理强度：列表来自引擎自己（`claude` / `codex`），不是 ActSpace 的模型连接。 */
function EngineModelFields({ engine, value, onChange, disabled }: {
  engine: AgentEngine;
  value: AgentEngineModel | undefined;
  onChange: (next: AgentEngineModel) => void;
  disabled: boolean;
}) {
  const status = useEngineStatus(engine);
  const available = status.status === "ready" && status.available;
  const picker = useEngineModelPicker(engine, available, value);
  const locked = disabled || status.status === "loading" || picker.waiting;
  const placeholder = status.status === "loading" || picker.waiting ? "读取中…" : undefined;
  const name = ENGINE_META[engine].name;
  return (
    <>
      <FormField label="模型">
        <Select ariaLabel={`${name} 的模型`} value={value?.model ?? ""} options={picker.modelOptions} disabled={locked} placeholder={placeholder} className="w-full" onValueChange={(model) => onChange(picker.next({ model }))} />
      </FormField>
      <FormField label="推理强度">
        <Select ariaLabel={`${name} 的推理强度`} value={value?.effort ?? ""} options={picker.effortOptions} disabled={locked} placeholder={placeholder} className="w-full" onValueChange={(effort) => onChange(picker.next({ effort }))} />
      </FormField>
      {picker.listFailed ? <EngineListFailure engine={engine} onRetry={picker.reload} /> : null}
    </>
  );
}

function ConfigSummary({ config }: { config: AgentDetail["config"] }) {
  return (
    <div className="grid grid-cols-[max-content_minmax(0,1fr)] items-center gap-x-1.5 gap-y-2 rounded-act-md border border-line bg-surface-subtle p-2.5 text-act-xs text-text-muted">
      <span className="whitespace-nowrap text-text-faint">插件包</span>
      <span className="flex min-w-0 flex-wrap items-center gap-1.5">
        {config.bundles.length > 0 ? config.bundles.map((name) => <span key={name} className={CHIP_CLASS}>{name}</span>) : <span className="text-text-faint">没有</span>}
      </span>
      <span className="whitespace-nowrap text-text-faint">context 文件</span>
      <span className="flex min-w-0 flex-wrap items-center gap-1.5">
        {config.contextFiles.length > 0 ? config.contextFiles.map((name) => <code key={name} className="min-w-0 max-w-full break-all rounded-act-xs bg-surface px-1.5 text-act-xs text-text-main">{name}</code>) : <span className="text-text-faint">没有</span>}
      </span>
    </div>
  );
}

function SettingsBody({ member, pending, setPending, onOpenChange }: {
  member: SpaceMemberView;
  pending: boolean;
  setPending: (pending: boolean) => void;
  onOpenChange: (open: boolean) => void;
}) {
  const { state, reload } = useAsyncLoad(async () => {
    const detail = await getAgentDetail(member.agentId);
    if (!detail) throw new Error("这个 Agent 已被删除。");
    return detail;
  }, [member.agentId]);
  // 用户改过才记下；没改时跟着读回来的当前值走。外部引擎 Agent 改的是 `engineModel`，普通 Agent 改的是 `model`。
  const [draft, setDraft] = useState<{ readonly model: AgentModelRef | null } | null>(null);
  const [engineDraft, setEngineDraft] = useState<AgentEngineModel | null>(null);
  const [error, setError] = useState<string | null>(null);

  const engine = engineOfAgentId(member.agentId);
  const detail = state.status === "ready" ? state.value : null;
  const model = draft ? draft.model : (detail?.agent.model ?? null);
  const engineModel = engineDraft ?? detail?.agent.engineModel;
  const changed = detail !== null && (engine ? !sameEngineModel(engineModel, detail.agent.engineModel) : !sameModel(model, detail.agent.model));

  const save = async () => {
    if (!detail || !changed || pending) return;
    setPending(true);
    setError(null);
    try {
      await updateAgent(member.agentId, engine ? { engineModel: engineModel ?? {} } : { model });
      notifySpace("模型已改");
      setPending(false);
      onOpenChange(false);
    } catch (failure) {
      setError(describeFailure(failure, "没能保存，请稍后重试。"));
      setPending(false);
    }
  };

  return (
    <form className="flex flex-col gap-4" onSubmit={(event) => { event.preventDefault(); void save(); }}>
      <div className="flex items-start gap-3">
        <AgentAvatar id={member.agentId} avatar={member.avatar} size={40} local={member.local} />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="truncate text-act-md font-semibold text-text-main">{member.name}</span>
            {engine ? <TemporaryTag /> : null}
            {member.local ? <span className={CHIP_CLASS}>只在这个 Space</span> : null}
          </div>
          {member.description ? <p className="mt-0.5 text-act-xs leading-relaxed text-text-muted">{member.description}</p> : null}
        </div>
      </div>
      {state.status === "loading" ? <LoadingNote /> : null}
      {state.status === "error" ? <LoadFailure message={state.message} onRetry={reload} /> : null}
      {detail && engine ? (
        <EngineModelFields engine={engine} value={engineModel} onChange={setEngineDraft} disabled={pending} />
      ) : detail ? (
        <>
          <FormField label="模型" hint="改的是这个 Agent 的模型，所有地方都生效。">
            <AgentModelSelect value={model} onChange={(next) => setDraft({ model: next })} disabled={pending} ariaLabel="模型" />
          </FormField>
          <FormField label="配置">
            <ConfigSummary config={detail.config} />
          </FormField>
        </>
      ) : null}
      <FormError message={error} />
      <DialogFooter className="mt-1">
        <Button variant="secondary" size="md" onClick={() => onOpenChange(false)} disabled={pending}>取消</Button>
        <Button type="submit" variant="primary" size="md" busy={pending} disabled={pending || !changed}>保存</Button>
      </DialogFooter>
    </form>
  );
}

/** 服务器成员的设置：没有模型选择（模型在服务器上，改它去 设置 › Agent 服务器），这里只读地列出角色和模型。 */
function ServerSettingsBody({ member, onOpenChange }: { member: SpaceMemberView; onOpenChange: (open: boolean) => void }) {
  const view = useServerMemberView(member);
  const { openHostSettings } = useSpaceNav();
  const hand = serverModeOf(member, view) === "hand";
  return (
    <div className="flex flex-col gap-4" data-server-settings>
      <div className="flex items-start gap-3">
        <AgentAvatar id={member.agentId} avatar={member.avatar} size={40} off={view.state !== "connected"} />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="truncate text-act-md font-semibold text-text-main">{member.name}</span>
            <ServerTag />
          </div>
        </div>
      </div>
      <FormField label="角色">
        <span className="text-act-sm text-text-main">{hand ? "手" : "Agent"}</span>
      </FormField>
      {hand ? null : (
        <FormField label="模型">
          <span className="flex items-center gap-2">
            <span className="min-w-0 flex-1 truncate text-act-sm text-text-main">{serverModelText(view)}</span>
            <Button variant="ghost" size="xs" onClick={() => { onOpenChange(false); openHostSettings(view.hostId); }}>去设置</Button>
          </span>
        </FormField>
      )}
      <DialogFooter className="mt-1">
        <Button variant="secondary" size="md" onClick={() => onOpenChange(false)}>关闭</Button>
      </DialogFooter>
    </div>
  );
}

/** 成员设置弹窗（规范第 8 节）：模型下拉改的是这个 Agent 本身；配置只读。外部引擎 Agent 只有引擎自己的模型和推理强度，没有配置。 */
export function MemberSettingsDialog({ open, onOpenChange, member }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  member: SpaceMemberView;
}) {
  const [pending, setPending] = useState(false);
  const guarded = guardedOpenChange(pending, onOpenChange);
  return (
    <Dialog open={open} onOpenChange={guarded}>
      <DialogContent size="md" closeOnOutsideClick={false} className="flex max-h-[calc(100vh_-_64px)] flex-col gap-4 overflow-y-auto p-5">
        <DialogTitle className={DIALOG_TITLE_CLASS}>{`${member.name} 的设置`}</DialogTitle>
        {member.location === "server"
          ? <ServerSettingsBody member={member} onOpenChange={guarded} />
          : <SettingsBody member={member} pending={pending} setPending={setPending} onOpenChange={guarded} />}
      </DialogContent>
    </Dialog>
  );
}
