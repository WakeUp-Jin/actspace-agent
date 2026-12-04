import { useEffect, useMemo, useState } from "react";
import type { AgentModelRef, UsableModelView } from "@actspace/shared";
import { modelsApi } from "../../../api/models";
import { Select } from "../../ui/Select";
import { modelLabelOf, modelSelectOptions, refToValue, valueToRef } from "../roster/agent-model-options";

// 可用模型列表：整个窗口读一次，缓存在模块里；超过 30 秒再次用到时在后台刷新，期间先给旧的。
const REFRESH_MS = 30_000;
let cached: { readonly models: readonly UsableModelView[]; readonly at: number } | null = null;
let inflight: Promise<void> | null = null;
let failed = false;
const listeners = new Set<() => void>();

function refresh(): Promise<void> {
  if (!inflight) {
    inflight = modelsApi.listUsable({ purpose: "chat" }).then(
      (result: { models: UsableModelView[] }) => { cached = { models: result.models, at: Date.now() }; failed = false; },
      () => { failed = true; },
    ).finally(() => {
      inflight = null;
      for (const listener of listeners) listener();
    });
  }
  return inflight;
}

export type UsableModels = { readonly status: "loading" | "ready"; readonly models: readonly UsableModelView[] | null };

/** 可用的对话模型。读取失败时 `models` 为 null、状态为 ready：下拉只显示当前值，下次用到时再试。 */
export function useUsableModels(): UsableModels {
  const [, bump] = useState(0);
  useEffect(() => {
    const listener = () => bump((n) => n + 1);
    listeners.add(listener);
    if (!cached || Date.now() - cached.at > REFRESH_MS) void refresh();
    return () => { listeners.delete(listener); };
  }, []);
  if (cached) return { status: "ready", models: cached.models };
  return failed ? { status: "ready", models: null } : { status: "loading", models: null };
}

/** 测试用：清掉缓存。 */
export function resetUsableModelsCache(): void {
  cached = null;
  inflight = null;
  failed = false;
}

/** Agent 的模型下拉：成员设置弹窗、Space 设置「成员」共用。选项取自可用的对话模型。 */
export function AgentModelSelect({ value, onChange, disabled = false, ariaLabel, nullLabel }: {
  value: AgentModelRef | null;
  onChange: (next: AgentModelRef | null) => void;
  disabled?: boolean;
  ariaLabel: string;
  nullLabel?: string;
}) {
  const usable = useUsableModels();
  const options = useMemo(() => {
    if (usable.models) return modelSelectOptions(usable.models, value, nullLabel);
    // 还没读到列表：只放当前值，别把它标成「已不可用」。
    return [{ value: refToValue(value), label: value ? modelLabelOf(value, null) : (nullLabel ?? "用会话默认的模型") }];
  }, [usable.models, value, nullLabel]);
  return (
    <Select
      value={refToValue(value)}
      options={options}
      ariaLabel={ariaLabel}
      disabled={disabled || usable.status === "loading"}
      className="w-full"
      onValueChange={(next) => onChange(valueToRef(next, value))}
    />
  );
}
