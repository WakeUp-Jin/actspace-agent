import { useEffect, useRef, useState } from "react";
import type { ChannelView, SourceDefinition } from "@actspace/shared";
import { listChannelRouteTargets, listChannels } from "../../../api/subscriptions";

/**
 * 「接到这里的渠道」每行第二行写什么（V1-07 第 7.3 节）：渠道的默认 Space 就是这里写「默认送到这里」，
 * 否则写「这些群送到这里：A、B」（GitHub 写仓库）。纯函数：`names` 是群 ID 到群名的对照，查不到的用 ID。
 */
export function managedDetail(channel: ChannelView, source: SourceDefinition | undefined, spaceId: string, names: ReadonlyMap<string, string> | undefined): string {
  if (channel.spaceId === spaceId) return "默认送到这里";
  const keys = Object.entries(channel.routes).filter(([, target]) => target === spaceId).map(([key]) => key);
  if (keys.length === 0) return "送到这里";
  return `这些${source?.channel?.route?.label ?? "群"}送到这里：${keys.map((key) => names?.get(key) ?? key).join("、")}`;
}

export type ManagedChannels = {
  /** 渠道记录：读到之前是空的。 */
  readonly channels: readonly ChannelView[];
  /** 每个渠道里「群 ID → 群名」；只有向来源要可选项的渠道（飞书）才有，要不到就没有，界面退回显示 ID。 */
  readonly groupNames: ReadonlyMap<string, ReadonlyMap<string, string>>;
};

/**
 * 读一次渠道，再给「有群送到这里」的渠道（`targets: "source"`）取群名。群名是锦上添花：失败就算了，不弹错。
 * `refreshKey` 变了（订阅列表重读了）就重新读。
 */
export function useManagedChannels(spaceId: string, sources: readonly SourceDefinition[] | null, refreshKey: unknown): ManagedChannels {
  const [channels, setChannels] = useState<readonly ChannelView[]>([]);
  const [groupNames, setGroupNames] = useState<ReadonlyMap<string, ReadonlyMap<string, string>>>(new Map());
  const requested = useRef(new Set<string>());
  const mounted = useRef(true);
  useEffect(() => () => { mounted.current = false; }, []);

  useEffect(() => {
    let live = true;
    listChannels().then((list) => { if (live) setChannels(list); }, () => {});
    return () => { live = false; };
  }, [refreshKey]);

  useEffect(() => {
    if (!sources) return;
    for (const channel of channels) {
      const source = sources.find((item) => item.kind === channel.kind);
      const routedHere = Object.values(channel.routes).some((target) => target === spaceId);
      if (!routedHere || source?.channel?.route?.targets !== "source") continue;
      // 同一份渠道记录只问一次；渠道改过（updatedAt 变了）再问。
      const stamp = `${channel.id}:${channel.updatedAt}`;
      if (requested.current.has(stamp)) continue;
      requested.current.add(stamp);
      const settle = (names: ReadonlyMap<string, string>) => { if (mounted.current) setGroupNames((current) => new Map(current).set(channel.id, names)); };
      listChannelRouteTargets({ kind: channel.kind, account: { id: channel.id, name: channel.name, config: channel.config } }).then(
        (targets) => settle(new Map(targets.map((target) => [target.key, target.label]))),
        () => settle(new Map()),
      );
    }
  }, [channels, sources, spaceId]);

  return { channels, groupNames };
}
