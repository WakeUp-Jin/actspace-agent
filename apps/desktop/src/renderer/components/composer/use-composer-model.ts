import { useEffect, useRef, useState } from "react";
import type { ModelSelectionId, UsableModelView } from "@actspace/shared";
import { DEFAULT_MODEL_ID, MODEL_LIST } from "@actspace/shared";
import type { ClientSessionCell } from "@actspace/client/sessions";
import type { SessionModelSelection } from "@actspace/shared/runtime-v2";
import { tasksApi } from "../../api/tasks";
import { jsonEqual } from "../../json-equal";
import { useProjectionSelect } from "../../session";
import { selectedModelText } from "../../model-option-groups";
import type { RunTarget } from "../../target/run-target";
import { useModelCatalog } from "../../target/use-model-catalog";
import type { ModelPickerOptions } from "./ModelPicker";
import { currentModelRuntimeOptions, modelDefaultRuntimeOptions, type ComposerModelOption, type ComposerModelRuntimeOptions } from "./model-options";

const LEGACY_MODEL_OPTIONS: ComposerModelOption[] = MODEL_LIST.map((spec) => ({
  id: spec.id,
  label: spec.label,
  provider: spec.provider,
  apiModel: spec.apiModel,
  thinkingDefault: spec.thinkingDefault,
  supportsThinkingToggle: spec.supportsThinkingToggle,
  reasoningMandatory: false,
}));

export type ComposerModelPicks = {
  readonly owner: string | null;
  readonly modelId?: ModelSelectionId;
  readonly options: Partial<Record<ModelSelectionId, ComposerModelRuntimeOptions>>;
};

function picksFor(picks: ComposerModelPicks, sessionId: string | null): ComposerModelPicks {
  if (picks.owner === sessionId) return picks;
  return picks.owner === null ? { ...picks, owner: sessionId } : { owner: sessionId, options: {} };
}

function selectSavedModelSelection(cell: ClientSessionCell | null): SessionModelSelection | null {
  return cell?.snapshot?.modelSelection ?? null;
}

function savedRuntimeOptionsOf(selection: SessionModelSelection): ComposerModelRuntimeOptions {
  return { thinkingEnabled: selection.thinkingEnabled, ...(selection.speed ? { speed: selection.speed } : {}), ...(selection.reasoningEffort ? { reasoningEffort: selection.reasoningEffort } : {}) };
}

export type ComposerModelControl = {
  readonly modelPicks?: ComposerModelPicks;
  readonly setModelPicks?: React.Dispatch<React.SetStateAction<ComposerModelPicks>>;
};

export type ComposerModelSource = ComposerModelControl & {
  readonly target: RunTarget;
  readonly sessionId: string | null;
  /** 设置页的可用模型；缺省时用内置模型表（老调用方和测试）。 */
  readonly models?: UsableModelView[];
  readonly defaultModelId?: ModelSelectionId;
  /** 会话级当前模型；提供时由上层持有。 */
  readonly selectedModelId?: ModelSelectionId;
  readonly onSelectedModelChange?: (modelId: ModelSelectionId) => void;
  /** 远端 readiness 是否 ready：远端没就绪时模型不可用，也不下发 configure。 */
  readonly remoteReady: boolean;
  /** 一起下发给 configure 的 Skills。 */
  readonly selectedSkills: readonly string[];
  /** 选择变化时给会话下发 configure；消息流里的提问编辑器传 false，发送时再随提交一起配置。 */
  readonly configure?: boolean;
  /** 外部引擎会话：不用设置页的模型，永远可发，也不下发 configure。 */
  readonly engine?: boolean;
};

/**
 * 09 T30：输入框的模型。本机按设置页的模型表选、带 Thinking / 推理强度等运行时选项；远端读 Host 的模型目录（15）。
 * 选中的模型和运行时选项变化时，给当前会话下发 configure。
 */
export function useComposerModel({ target, sessionId, models, defaultModelId, modelPicks, setModelPicks, selectedModelId: controlledSelectedModelId, onSelectedModelChange, remoteReady, selectedSkills, configure = true, engine = false }: ComposerModelSource) {
  const isRemoteTarget = target.kind === "remote";
  const modelList: ComposerModelOption[] = models === undefined
    ? LEGACY_MODEL_OPTIONS
    : models.map((model) => ({
        id: model.key,
        label: model.label,
        provider: model.provider,
        apiModel: model.apiModel,
        connectionId: model.connectionId,
        connectionLabel: model.connectionLabel,
        thinkingDefault: model.thinkingDefault,
        defaultSpeed: isRemoteTarget ? undefined : model.capabilities.defaultSpeed,
        supportsThinkingToggle: model.capabilities.thinkingToggle,
        reasoningEfforts: model.capabilities.reasoningEfforts,
        reasoningDefaultEffort: model.capabilities.reasoningDefaultEffort,
        reasoningMandatory: model.capabilities.reasoningMandatory === true,
      }));
  // 会话保存的选择（模型、连接、速度、思考开关和强度）：打开、刷新、重开都以它为准，没有时才用上层给的默认。
  const savedSelection = useProjectionSelect<SessionModelSelection | null>(selectSavedModelSelection, jsonEqual, sessionId);
  const savedModelId = savedSelection ? modelList.find((spec) => spec.id === savedSelection.model)?.id : undefined;
  // 用户在这条会话里的操作；换到别的会话就作废（新建页发出第一条消息变成会话时保留）。
  const [localPicks, setLocalPicks] = useState<ComposerModelPicks>({ owner: sessionId, options: {} });
  const ownPicks = modelPicks ?? picksFor(localPicks, sessionId);
  const setPicks = setModelPicks ?? setLocalPicks;
  if (!modelPicks && ownPicks !== localPicks) setLocalPicks(ownPicks);
  const selectedModelId = ownPicks.modelId ?? savedModelId ?? controlledSelectedModelId ?? defaultModelId ?? DEFAULT_MODEL_ID;
  const selectedModelSpec = modelList.find((spec) => spec.id === selectedModelId);
  const available = engine || (isRemoteTarget ? remoteReady : selectedModelSpec !== undefined);
  const savedRuntimeOptions = savedSelection && savedModelId === selectedModelId ? savedRuntimeOptionsOf(savedSelection) : undefined;
  const runtimeOptions = currentModelRuntimeOptions(selectedModelSpec, ownPicks.options[selectedModelId] ?? savedRuntimeOptions);
  const catalog = useModelCatalog(target, sessionId, { models: modelList, defaultModelId, selectedModelId, onSelect: selectLocalModel });
  const pickerOptions: ModelPickerOptions = {
    find: (modelId) => modelList.find((spec) => spec.id === modelId),
    values: { ...(savedRuntimeOptions ? { [selectedModelId]: savedRuntimeOptions } : {}), ...ownPicks.options },
    onChange: updateModelRuntimeOptions,
  };

  // 只有用户在这条会话里选了模型、速度或思考强度，才带上模型相关字段：打开、刷新、重开不改会话保存的选择；单独改技能只带技能。
  const touched = ownPicks.modelId !== undefined || Object.keys(ownPicks.options).length > 0;
  const configurationKey = JSON.stringify({
    ...(touched ? { model: isRemoteTarget ? catalog.selectedModelId : selectedModelId, ...runtimeOptions } : {}),
    selectedSkillIds: selectedSkills,
  });
  const lastConfigurationRef = useRef<{ sessionId: string; key: string } | null>(null);
  useEffect(() => {
    if (engine || !configure || !sessionId || (isRemoteTarget && !remoteReady)) return;
    const previous = lastConfigurationRef.current;
    lastConfigurationRef.current = { sessionId, key: configurationKey };
    // 打开会话（包括远端刚就绪）本身不下发；之后的选择变化才下发。
    if (!previous || previous.sessionId !== sessionId || previous.key === configurationKey) return;
    void tasksApi.command({ sessionId, op: "configure", configuration: JSON.parse(configurationKey) }).catch(error => console.error("Failed to update execution configuration", error));
  }, [engine, configure, sessionId, configurationKey, isRemoteTarget, remoteReady]);

  function selectLocalModel(modelId: string) {
    setPicks((current) => ({ ...picksFor(current, sessionId), modelId: modelId as ModelSelectionId }));
    onSelectedModelChange?.(modelId as ModelSelectionId);
  }

  function selectRemoteModel(modelId: string) {
    setPicks((current) => ({ ...picksFor(current, sessionId), modelId: modelId as ModelSelectionId }));
    catalog.selectModel(modelId);
  }

  function updateModelRuntimeOptions(
    modelId: ModelSelectionId,
    update: (current: ComposerModelRuntimeOptions) => ComposerModelRuntimeOptions,
  ) {
    const model = modelList.find((candidate) => candidate.id === modelId);
    const base = ownPicks.options[modelId] ?? (savedModelId === modelId && savedSelection ? savedRuntimeOptionsOf(savedSelection) : undefined) ?? modelDefaultRuntimeOptions(model);
    const next = update(base);
    setPicks((current) => {
      const own = picksFor(current, sessionId);
      return {
        ...own,
        ...(modelPicks && modelId === selectedModelId ? { modelId } : {}),
        options: { ...own.options, [modelId]: next },
      };
    });
  }

  const remoteSelectedModel = isRemoteTarget
    ? catalog.catalog.groups.flatMap((group) => group.models).find((model) => model.id === catalog.selectedModelId)
    : undefined;
  const local = isRemoteTarget ? undefined : selectedModelText(catalog.catalog.groups, selectedModelId);
  const displayLabel = isRemoteTarget
    ? remoteSelectedModel?.label ?? (catalog.catalog.groups.length === 0 ? "等待 Host 模型" : catalog.selectedModelId || "选择模型")
    : local?.label ?? (modelList.length === 0 ? "未连接模型" : selectedModelId);
  const title = isRemoteTarget
    ? `${target.kind === "remote" ? target.hostName : ""} / ${displayLabel}`
    : local?.title ?? (modelList.length === 0 ? "请先在设置中连接模型服务" : selectedModelId);

  return {
    /** 本机选中的模型 id（发送时带上；远端由 Host 侧的选择决定）。 */
    selectedModelId,
    available,
    runtimeOptions,
    speed: selectedModelSpec?.defaultSpeed ? {
      defaultSpeed: selectedModelSpec.defaultSpeed,
      value: runtimeOptions.speed,
      onChange: (speed: ComposerModelRuntimeOptions["speed"]) => updateModelRuntimeOptions(selectedModelId, previous => ({ ...previous, speed })),
    } : undefined,
    catalog: catalog.catalog,
    catalogSelectedModelId: catalog.selectedModelId,
    selectModel: isRemoteTarget ? selectRemoteModel : catalog.selectModel,
    /** 远端模型没有运行时选项。 */
    pickerOptions: isRemoteTarget ? undefined : pickerOptions,
    displayLabel,
    title,
  };
}
