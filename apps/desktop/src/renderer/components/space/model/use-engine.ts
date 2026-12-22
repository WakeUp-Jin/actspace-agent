import { useCallback, useEffect, useState } from "react";
import type { AgentEngine } from "@actspace/shared";
import { detectEngine, listEngineModels, type EngineModelOption, type EngineStatus } from "../../../api/engines";

// 本机引擎的状态和模型：窗口里每个引擎读一次，缓存在模块里。驱动那边也缓存 60 秒，所以这里 30 秒后再用到时才重读。
const STATUS_TTL_MS = 30_000;
type Cached<T> = { value: T; at: number };
const statuses = new Map<AgentEngine, Cached<EngineStatus>>();
const statusInflight = new Map<AgentEngine, Promise<void>>();
const models = new Map<AgentEngine, Cached<readonly EngineModelOption[]>>();
const modelsInflight = new Map<AgentEngine, Promise<void>>();
const revisions = new Map<AgentEngine, number>();
const listeners = new Set<() => void>();
const notify = () => { for (const listener of listeners) listener(); };

function loadStatus(engine: AgentEngine, force = false): void {
  const cached = statuses.get(engine);
  if ((!force && cached && Date.now() - cached.at < STATUS_TTL_MS) || statusInflight.has(engine)) return;
  const revision = revisions.get(engine);
  const pending = detectEngine(engine)
    // 读不到就当不可用，不抛：卡片和详情都有「不可用」的样子。
    .catch((): EngineStatus => ({ available: false }))
    .then((value) => { if (revisions.get(engine) === revision) statuses.set(engine, { value, at: Date.now() }); })
    .finally(() => { if (statusInflight.get(engine) === pending) { statusInflight.delete(engine); notify(); } });
  statusInflight.set(engine, pending);
}

function loadModels(engine: AgentEngine, force = false): void {
  const cached = models.get(engine);
  if ((!force && cached && Date.now() - cached.at < STATUS_TTL_MS) || modelsInflight.has(engine)) return;
  const revision = revisions.get(engine);
  const pending = listEngineModels(engine)
    .catch((): readonly EngineModelOption[] => [])
    .then((value) => { if (revisions.get(engine) === revision) models.set(engine, { value, at: Date.now() }); })
    .finally(() => { if (modelsInflight.get(engine) === pending) { modelsInflight.delete(engine); notify(); } });
  modelsInflight.set(engine, pending);
}

function useVersion(): void {
  const [, bump] = useState(0);
  useEffect(() => {
    const listener = () => bump((n) => n + 1);
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  }, []);
}

export type EngineStatusState =
  | { readonly status: "loading" }
  | { readonly status: "ready"; readonly available: boolean; readonly reason?: string };

/** 本机有没有这个引擎的命令。`engine` 为空（普通 Agent）时一直是 ready 且可用，不发请求。 */
export function useEngineStatus(engine: AgentEngine | undefined): EngineStatusState {
  useVersion();
  const revision = engine && revisions.get(engine);
  useEffect(() => { if (engine) loadStatus(engine); }, [engine, revision]);
  if (!engine) return { status: "ready", available: true };
  const cached = statuses.get(engine);
  if (!cached) return { status: "loading" };
  return { status: "ready", available: cached.value.available, ...(cached.value.reason ? { reason: cached.value.reason } : {}) };
}

export type EngineModelsState = {
  readonly loading: boolean;
  readonly models: readonly EngineModelOption[];
  readonly reload: () => void;
};

/** 引擎的模型列表；`enabled` 为 false（没装、还没打开设置）时不读。 */
export function useEngineModels(engine: AgentEngine | undefined, enabled: boolean): EngineModelsState {
  useVersion();
  const revision = engine && revisions.get(engine);
  useEffect(() => { if (engine && enabled) loadModels(engine); }, [engine, enabled, revision]);
  const reload = useCallback(() => { if (engine) loadModels(engine, true); }, [engine]);
  if (!engine || !enabled) return { loading: false, models: [], reload };
  const cached = models.get(engine);
  return { loading: !cached || modelsInflight.has(engine), models: cached?.value ?? [], reload };
}

/** An older in-flight query must not populate either cache after a path change. */
export function invalidateEngine(engine: AgentEngine): void {
  revisions.set(engine, (revisions.get(engine) ?? 0) + 1);
  statuses.delete(engine);
  statusInflight.delete(engine);
  models.delete(engine);
  modelsInflight.delete(engine);
  notify();
}

/** 测试用：清掉缓存。 */
export function resetEngineCache(): void {
  statuses.clear();
  statusInflight.clear();
  models.clear();
  modelsInflight.clear();
}
