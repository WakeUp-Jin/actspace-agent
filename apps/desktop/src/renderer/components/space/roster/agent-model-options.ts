import type { AgentModelRef, UsableModelView } from "@actspace/shared";
import type { SelectOption } from "../../ui/Select";

/** 下拉里「不单独指定」的取值：用会话默认的模型（`model: null`）。 */
export const DEFAULT_MODEL_VALUE = "";

const SEPARATOR = "\u0001";

export const modelValueOf = (model: Pick<UsableModelView, "key" | "connectionId">): string =>
  model.connectionId ? `${model.key}${SEPARATOR}${model.connectionId}` : model.key;

/** 当前 Agent 的模型引用 → 下拉的值。 */
export const refToValue = (ref: AgentModelRef | null): string =>
  ref === null ? DEFAULT_MODEL_VALUE : ref.connectionId ? `${ref.model}${SEPARATOR}${ref.connectionId}` : ref.model;

/** 下拉的值 → 模型引用（保留原来的思考档位，没有就用模型默认）。 */
export function valueToRef(value: string, previous: AgentModelRef | null): AgentModelRef | null {
  if (value === DEFAULT_MODEL_VALUE) return null;
  const [model, connectionId] = value.split(SEPARATOR);
  return {
    model: model as AgentModelRef["model"],
    thinking: previous && previous.model === model ? previous.thinking : null,
    ...(connectionId ? { connectionId } : {}),
  };
}

/** 下拉选项。Agent 当前用的模型不在可用列表里（连接被删等）时，补一项让它仍然显示。 */
export function modelSelectOptions(models: readonly UsableModelView[], current: AgentModelRef | null, defaultLabel = "用会话默认的模型"): SelectOption[] {
  const options: SelectOption[] = [{ value: DEFAULT_MODEL_VALUE, label: defaultLabel }];
  for (const model of models) {
    options.push({ value: modelValueOf(model), label: model.connectionLabel ? `${model.label} · ${model.connectionLabel}` : model.label, ...(model.connectionLabel ? { group: model.connectionLabel } : {}) });
  }
  const currentValue = refToValue(current);
  if (current && !options.some((option) => option.value === currentValue)) {
    options.push({ value: currentValue, label: `${current.model.replace(/^[^:]+:/, "")}（已不可用）` });
  }
  return options;
}

/** 卡片和详情里的模型标签；没单独指定时写「默认模型」。 */
export function modelLabelOf(ref: AgentModelRef | null, models: readonly UsableModelView[] | null): string {
  if (!ref) return "默认模型";
  const found = models?.find((model) => model.key === ref.model && (!ref.connectionId || model.connectionId === ref.connectionId));
  return found?.label ?? ref.model.replace(/^[^:]+:/, "");
}
