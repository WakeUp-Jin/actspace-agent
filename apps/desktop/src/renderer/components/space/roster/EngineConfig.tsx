import { useEffect, useMemo, useState } from "react";
import type { AgentEngine, AgentEngineModel, AgentRecord } from "@actspace/shared";
import { updateAgent } from "../../../api/agents";
import { describeFailure } from "../../../hooks/use-async-load";
import { Button } from "../../ui/Button";
import { Select, type SelectOption } from "../../ui/Select";
import { useEngineModels } from "../model/use-engine";
import { effortOptionsOf, engineModelChoices, ENGINE_META, modelOptionsOf, nextEngineModel } from "./engine-agent";

const ROW_CLASS = "flex min-h-[44px] items-center gap-3 px-3.5 py-2";
const SELECT_CLASS = "w-[168px] max-[480px]:w-[132px]";

export type EngineModelPicker = {
  readonly modelOptions: SelectOption[];
  readonly effortOptions: SelectOption[];
  /** 列表还在读：两个下拉先禁用。 */
  readonly waiting: boolean;
  /** 本机装了，列表却是空的：给一行失败和「重试」。 */
  readonly listFailed: boolean;
  readonly reload: () => void;
  /** 改一项后要存的 `engineModel`（模型换了、旧强度不支持就清掉）。 */
  readonly next: (patch: { readonly model: string } | { readonly effort: string }) => AgentEngineModel;
};

/** 引擎自己的模型列表做成两个下拉的选项。名册详情和成员设置弹窗共用；本机没装时只剩「默认」。 */
export function useEngineModelPicker(engine: AgentEngine, available: boolean, value: AgentEngineModel | undefined): EngineModelPicker {
  const listed = useEngineModels(engine, available);
  const choices = useMemo(() => engineModelChoices(available, listed.models), [available, listed.models]);
  const modelOptions = useMemo(() => modelOptionsOf(choices, available ? value?.model : undefined), [available, choices, value?.model]);
  const effortOptions = useMemo(() => effortOptionsOf(choices, value?.model, available ? value?.effort : undefined), [available, choices, value?.model, value?.effort]);
  return {
    modelOptions,
    effortOptions,
    waiting: available && listed.loading,
    listFailed: available && !listed.loading && listed.models.length === 0,
    reload: listed.reload,
    next: (patch) => nextEngineModel(choices, value, patch),
  };
}

export function EngineListFailure({ engine, onRetry, className }: { engine: AgentEngine; onRetry: () => void; className?: string }) {
  return (
    <div role="alert" className={className ?? "flex items-center gap-2 text-act-sm text-text-muted"}>
      <span className="min-w-0 flex-1 text-on-danger">读不到 {ENGINE_META[engine].name} 的模型列表</span>
      <Button variant="secondary" size="xs" onClick={onRetry}>重试</Button>
    </div>
  );
}

/**
 * 外部引擎 Agent 详情「配置」里的两个下拉：模型、推理强度。改了就存，只传 `engineModel`；选「默认」就是不传这一项。
 * 本机没装时下拉只剩「默认」；模型列表读不到时给一行失败和「重试」。
 */
export function EngineConfig({ agent, engine, available, notify }: {
  agent: AgentRecord;
  engine: AgentEngine;
  available: boolean;
  notify: (text: string) => void;
}) {
  const [saved, setSaved] = useState<AgentEngineModel | undefined>(agent.engineModel);
  // 名册推回来的值变了（别处改的）：本地先显示值作废。
  useEffect(() => setSaved(agent.engineModel), [agent.engineModel]);
  const picker = useEngineModelPicker(engine, available, saved);

  const change = (patch: { readonly model: string } | { readonly effort: string }) => {
    const before = saved;
    const next = picker.next(patch);
    setSaved(next);
    updateAgent(agent.id, { engineModel: next }).then(
      () => notify("已保存"),
      (failure: unknown) => { setSaved(before); notify(describeFailure(failure, "没改成，请稍后重试。")); },
    );
  };

  return (
    <>
      <div className={ROW_CLASS}>
        <span className="min-w-0 flex-1 text-act-sm font-medium text-text-main">模型</span>
        <Select ariaLabel={`${ENGINE_META[engine].name} 的模型`} value={saved?.model ?? ""} options={picker.modelOptions} disabled={picker.waiting} placeholder={picker.waiting ? "读取中…" : undefined} className={SELECT_CLASS} onValueChange={(model) => change({ model })} />
      </div>
      <div className={ROW_CLASS}>
        <span className="min-w-0 flex-1 text-act-sm font-medium text-text-main">推理强度</span>
        <Select ariaLabel={`${ENGINE_META[engine].name} 的推理强度`} value={saved?.effort ?? ""} options={picker.effortOptions} disabled={picker.waiting} placeholder={picker.waiting ? "读取中…" : undefined} className={SELECT_CLASS} onValueChange={(effort) => change({ effort })} />
      </div>
      {picker.listFailed ? <EngineListFailure engine={engine} onRetry={picker.reload} className="flex items-center gap-2 px-3.5 py-2.5 text-act-sm text-text-muted" /> : null}
    </>
  );
}
