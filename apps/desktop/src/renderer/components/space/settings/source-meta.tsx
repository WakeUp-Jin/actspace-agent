import { useCallback, useEffect, useState } from "react";
import type { ComponentType } from "react";
import { Clock, GitPullRequest, Mail, Plug, Webhook } from "lucide-react";
import type { SourceDefinition, SubscriptionHealthState } from "@actspace/shared";
import { listSubscriptionSources } from "../../../api/subscriptions";
import { describeFailure } from "../../../hooks/use-async-load";
import { FeishuMark } from "../avatar/FeishuMark";

type SourceGlyph = ComponentType<{ size?: number | string; className?: string }>;

/** 来源图标块用的图标（飞书用飞书的标志，其余 lucide）；没见过的来源用通用图标。 */
const SOURCE_ICON: Readonly<Record<string, SourceGlyph>> = {
  feishu: FeishuMark,
  schedule: Clock,
  github: GitPullRequest,
  mail: Mail,
  email: Mail,
  webhook: Webhook,
};
export const sourceIconOf = (kind: string): SourceGlyph => SOURCE_ICON[kind] ?? Plug;

/** 选来源那一步每张卡的一句话（规范 11.1）；没有映射的用来源名。 */
const SOURCE_BLURB: Readonly<Record<string, string>> = {
  feishu: "群消息和私聊",
  schedule: "到点发一句话",
  github: "新 PR 和评论",
  mail: "白名单里的人来信",
  email: "白名单里的人来信",
  webhook: "本机地址，带签名",
};
export const sourceBlurbOf = (source: Pick<SourceDefinition, "kind" | "displayName">): string => SOURCE_BLURB[source.kind] ?? source.displayName;

/** 订阅状态标签（规范 11.1 的表）。 */
export const HEALTH_LABEL: Readonly<Record<SubscriptionHealthState, string>> = {
  connected: "已连接",
  connecting: "连接中",
  error: "出错",
  disabled: "已关",
  stopped: "已停",
};
export const HEALTH_TEXT_CLASS: Readonly<Record<SubscriptionHealthState, string>> = {
  connected: "text-operational",
  connecting: "text-text-faint",
  error: "text-on-danger",
  disabled: "text-text-faint",
  stopped: "text-text-faint",
};

// ---------- 来源目录：整个窗口读一次，各处共用 ----------

let cached: readonly SourceDefinition[] | null = null;
let inflight: Promise<void> | null = null;
const listeners = new Set<() => void>();

/** 测试用：丢掉缓存。 */
export function resetSourceDefinitionsCache(): void {
  cached = null;
  inflight = null;
}

export type SourceDefinitions =
  | { readonly status: "loading" }
  | { readonly status: "error"; readonly message: string; readonly retry: () => void }
  | { readonly status: "ready"; readonly sources: readonly SourceDefinition[] };

/** 已装的来源和字段表。读到后缓存；失败时给原因和重试。 */
export function useSourceDefinitions(): SourceDefinitions {
  const [error, setError] = useState<string | null>(null);
  const [, bump] = useState(0);
  const load = useCallback(() => {
    setError(null);
    if (!inflight) {
      inflight = listSubscriptionSources().then((sources) => { cached = sources; }).finally(() => { inflight = null; });
    }
    inflight.then(
      () => { for (const listener of listeners) listener(); },
      (failure: unknown) => setError(describeFailure(failure)),
    );
  }, []);
  useEffect(() => {
    const listener = () => bump((n) => n + 1);
    listeners.add(listener);
    if (!cached) load();
    return () => { listeners.delete(listener); };
  }, [load]);
  if (cached) return { status: "ready", sources: cached };
  if (error !== null) return { status: "error", message: error, retry: load };
  return { status: "loading" };
}
