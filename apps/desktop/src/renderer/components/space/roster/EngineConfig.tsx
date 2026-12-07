import { useEffect, useMemo, useState } from "react";
import type { AgentEngine, AgentEngineModel, AgentRecord } from "@actspace/shared";
import { updateAgent } from "../../../api/agents";
import { describeFailure } from "../../../hooks/use-async-load";
import { Button } from "../../ui/Button";
import { Select } from "../../ui/Select";
import { useEngineModels } from "../model/use-engine";
import { effortOptionsOf, engineModelChoices, ENGINE_META, modelOptionsOf, nextEngineModel } from "./engine-agent";

const ROW_CLASS = "flex min-h-[44px] items-center gap-3 px-3.5 py-2";
const SELECT_CLASS = "w-[168px] max-[480px]:w-[132px]";

/**
 * 外部引擎 Agent 详情「配置」里的两个下拉：模型、推理强度。改了就存，只传 `engineModel`；选「默认」就是不传这一项。
 * 本机没装时下拉只剩「默认」；Codex 的模型列表读不到时给一行失败和「重试」。
 */
export function EngineConfig({ agent, engine, available, notify }: {
  agent: AgentRecord;
  engine: AgentEngine;
  available: boolean;
  notify: (text: string) => void;
}) {
  const listed = useEngineModels(engine, available);
  const [saved, setSaved] = useState<AgentEngineModel | undefined>(agent.engineModel);
  // 名册推回来的值变了（别处改的）：本地先显示值作废。
  useEffect(() => setSaved(agent.engineModel), [agent.engineModel]);

  const choices = useMemo(() => engineModelChoices(available, listed.models), [available, listed.models]);
  const modelOptions = useMemo(() => modelOptionsOf(choices, available ? saved?.model : undefined), [available, choices, saved?.model]);
  const effortOptions = useMemo(() => effortOptionsOf(choices, saved?.model, available ? saved?.effort : undefined), [available, choices, saved?.model, saved?.effort]);
  const waiting = available && listed.loading;
  const listFailed = available && !listed.loading && listed.models.length === 0;

  const change = (patch: { readonly model: string } | { readonly effort: string }) => {
    const before = saved;
    const next = nextEngineModel(choices, before, patch);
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
        <Select ariaLabel={`${ENGINE_META[engine].name} 的模型`} value={saved?.model ?? ""} options={modelOptions} disabled={waiting} placeholder={waiting ? "读取中…" : undefined} className={SELECT_CLASS} onValueChange={(model) => change({ model })} />
      </div>
      <div className={ROW_CLASS}>
        <span className="min-w-0 flex-1 text-act-sm font-medium text-text-main">推理强度</span>
        <Select ariaLabel={`${ENGINE_META[engine].name} 的推理强度`} value={saved?.effort ?? ""} options={effortOptions} disabled={waiting} placeholder={waiting ? "读取中…" : undefined} className={SELECT_CLASS} onValueChange={(effort) => change({ effort })} />
      </div>
      {listFailed ? (
        <div role="alert" className="flex items-center gap-2 px-3.5 py-2.5 text-act-sm text-text-muted">
          <span className="min-w-0 flex-1 text-on-danger">读不到 {ENGINE_META[engine].name} 的模型列表</span>
          <Button variant="secondary" size="xs" onClick={listed.reload}>重试</Button>
        </div>
      ) : null}
    </>
  );
}
