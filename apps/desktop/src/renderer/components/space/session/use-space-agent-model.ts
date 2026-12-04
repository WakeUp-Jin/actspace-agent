import { useCallback, useEffect, useState } from "react";
import type { AgentModelRef } from "@actspace/shared";
import { updateAgent } from "../../../api/agents";
import { updateSpace } from "../../../api/spaces";
import { describeFailure } from "../../../hooks/use-async-load";
import { modelValueOf, valueToRef } from "../roster/agent-model-options";
import { COORD_TAB, type TabKey } from "../model/space-selectors";
import { useSpaceModel } from "../model/space-store-registry";
import { useAgent } from "../model/use-roster";
import { notifySpace } from "../toast/space-toast";
import { useSessionModels } from "./use-session-models";

/**
 * 输入框里唯一的模型入口：改这个 Agent 本身的模型（成员 `updateAgent`；协调 Agent `updateSpace` 的协调模型）。
 * 下一次叫醒它时生效；选中后先显示新值，写入失败时退回并 toast 原因。
 */
export function useSpaceAgentModel(spaceId: string, tabKey: TabKey): { selectedModelId: string | undefined; onChange: (modelId: string) => void } {
  const model = useSpaceModel(spaceId);
  const isCoordinator = tabKey === COORD_TAB;
  const { agent } = useAgent(isCoordinator ? null : tabKey);
  const models = useSessionModels();
  const stored: AgentModelRef | null = isCoordinator ? model.detail?.space.coordinator.model ?? null : agent?.model ?? null;
  const [optimistic, setOptimistic] = useState<AgentModelRef | null | undefined>(undefined);
  // 后端推回来的值变了（或换了标签），本地的先显示值就作废。
  useEffect(() => setOptimistic(undefined), [stored?.model, stored?.connectionId, tabKey, spaceId]);
  const current = optimistic === undefined ? stored : optimistic;

  const onChange = useCallback((modelId: string) => {
    const picked = models?.find((candidate) => candidate.key === modelId && (!current?.connectionId || candidate.connectionId === current.connectionId))
      ?? models?.find((candidate) => candidate.key === modelId);
    const next = picked ? valueToRef(modelValueOf(picked), current) : valueToRef(modelId, current);
    setOptimistic(next);
    const write = isCoordinator ? updateSpace(spaceId, { coordinatorModel: next }) : updateAgent(tabKey, { model: next });
    void write.then(() => notifySpace("模型已改")).catch((failure: unknown) => {
      setOptimistic(undefined);
      notifySpace(describeFailure(failure, "没能改模型，请稍后重试。"));
    });
  }, [models, current, isCoordinator, spaceId, tabKey]);

  return { selectedModelId: current?.model, onChange };
}
