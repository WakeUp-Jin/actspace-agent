import { useEffect, useMemo, useState } from "react";
import { Info } from "lucide-react";
import type { ChannelView, SourceDefinition, SpaceSummary } from "@actspace/shared";
import { listChannels, listSubscriptionSources } from "../../../api/subscriptions";
import { useAsyncLoad } from "../../../hooks/use-async-load";
import { Button } from "../../ui/Button";
import { LoadFailure, LoadingNote } from "../../space/roster/LoadNotice";
import type { ChannelEntry } from "../../space/nav/space-nav-context";
import { useSpaceList } from "../../space/model/use-space-list";
import { useSpaceView } from "../../space/model/view-store";
import { SourceIconTile } from "../../space/settings/SourcePicker";
import { PageHeader, PageShell, SettingGroup, SettingRow, useSettingsSaveNotice } from "../SettingsPrimitives";
import { ChannelForm } from "./ChannelForm";
import { CHANNEL_STATE_CLASS, CHANNEL_STATE_LABEL } from "./channel-copy";
import { cn } from "../../ui/cn";

type Loaded = { readonly sources: readonly SourceDefinition[]; readonly channels: readonly ChannelView[] };

const loadAll = async (): Promise<Loaded> => {
  const [sources, channels] = await Promise.all([listSubscriptionSources(), listChannels()]);
  return { sources, channels };
};

type Editing = { readonly source: SourceDefinition; readonly channel?: ChannelView };

/** 配置有更新时间，连接状态和失败原因可以独立变化。 */
function sameChannels(previous: readonly ChannelView[], next: readonly ChannelView[]): boolean {
  return previous.length === next.length && previous.every((channel, index) => {
    const other = next[index];
    return channel.id === other.id && channel.updatedAt === other.updatedAt
      && channel.status.state === other.status.state && channel.status.reason === other.status.reason;
  });
}

/** 新接入时默认选哪个 Space：带来的那个、最近看过的那个、第一个，都要没归档；一个都没有是空串。 */
export function pickDefaultSpace(spaces: readonly SpaceSummary[], ...preferred: readonly (string | null | undefined)[]): string {
  const active = spaces.filter((space) => space.state === "active");
  for (const id of preferred) if (id && active.some((space) => space.id === id)) return id;
  return active[0]?.id ?? "";
}

/**
 * 设置 › 渠道（V1-07 第 7.1 节）：飞书、邮件、GitHub 接入一次，再选消息送到哪个 Space。
 * 点「接入」「编辑」整页换成接入页，不弹窗。密钥只进不出。
 */
export function ChannelsPage({ entry, onEntryHandled }: { entry?: ChannelEntry | null; onEntryHandled?: () => void }) {
  const { state, reload, replace } = useAsyncLoad(loadAll, []);
  const spaceList = useSpaceList();
  const lastViewed = useSpaceView((view) => view.spaceId);
  const [editing, setEditing] = useState<Editing | null>(null);
  const [entrySpaceId, setEntrySpaceId] = useState<string | null>(null);
  const notify = useSettingsSaveNotice();

  // 状态推送只到正在查看的单个 Space。全局列表可见时只读渠道，不逐个订阅所有 Space。
  useEffect(() => {
    if (editing || state.status !== "ready" || spaceList.status !== "ready") return;
    let active = true;
    let busy = false;
    const timer = window.setInterval(async () => {
      if (document.hidden || busy) return;
      busy = true;
      try {
        const channels = await listChannels();
        if (active && !sameChannels(state.value.channels, channels)) replace({ ...state.value, channels });
      } catch {
        // 用整页加载确认并在失败时呈现原有的重试入口。
        if (active) reload();
      } finally { busy = false; }
    }, 10_000);
    return () => { active = false; window.clearInterval(timer); };
  }, [editing, state, spaceList.status, reload, replace]);

  // 带着目标进来：只消费一次。有渠道 id 就直接进它的编辑页；找不到就停在列表。
  useEffect(() => {
    if (!entry || state.status === "loading") return;
    if (entry.spaceId) setEntrySpaceId(entry.spaceId);
    if (entry.channelId && state.status === "ready") {
      const channel = state.value.channels.find((item) => item.id === entry.channelId);
      const source = channel ? state.value.sources.find((item) => item.kind === channel.kind) : undefined;
      if (channel && source) setEditing({ source, channel });
    }
    onEntryHandled?.();
  }, [entry, state, onEntryHandled]);

  const spaces = spaceList.spaces;
  const defaultSpaceId = useMemo(() => pickDefaultSpace(spaces, entrySpaceId, lastViewed), [spaces, entrySpaceId, lastViewed]);

  // 下拉要用 Space 列表：没读到之前不画表单，免得「消息送到」先显示成空的。
  if (spaceList.status !== "ready") {
    return (
      <PageShell>
        <PageHeader title="渠道" />
        {spaceList.status === "loading" ? <LoadingNote /> : <LoadFailure message={spaceList.message} onRetry={spaceList.retry} />}
      </PageShell>
    );
  }

  if (editing) {
    return (
      <PageShell>
        <ChannelForm
          key={editing.channel?.id ?? editing.source.kind}
          source={editing.source}
          {...(editing.channel ? { channel: editing.channel } : {})}
          defaultSpaceId={defaultSpaceId}
          spaces={spaces}
          onBack={() => { setEditing(null); reload(); }}
          onSaved={() => { notify(editing.channel ? "已保存" : `已接入${editing.source.displayName}`); setEditing(null); reload(); }}
          onDisconnected={() => { notify(`已断开${editing.source.displayName}`); setEditing(null); reload(); }}
        />
      </PageShell>
    );
  }

  return (
    <PageShell>
      <PageHeader title="渠道" />
      {state.status === "loading" ? <LoadingNote /> : null}
      {state.status === "error" ? <LoadFailure message={state.message} onRetry={reload} /> : null}
      {state.status === "ready" ? (
        <>
          <SettingGroup>
            {state.value.sources.filter((source) => source.configSchema.account.length > 0).flatMap((source) => {
              const mine = state.value.channels.filter((channel) => channel.kind === source.kind);
              if (mine.length === 0) {
                return [(
                  <SettingRow
                    key={source.kind}
                    leading={<SourceIconTile kind={source.kind} />}
                    title={source.displayName}
                    control={<Button variant="secondary" size="sm" aria-label={`接入${source.displayName}`} onClick={() => setEditing({ source })}>接入</Button>}
                  />
                )];
              }
              return mine.map((channel) => (
                <SettingRow
                  key={channel.id}
                  leading={<SourceIconTile kind={source.kind} />}
                  title={(
                    <>
                      <span className="min-w-0 truncate">{channel.name}</span>
                      <span className={cn("text-act-xs font-normal", CHANNEL_STATE_CLASS[channel.status.state])}>{CHANNEL_STATE_LABEL[channel.status.state]}</span>
                    </>
                  )}
                  description={(
                    <>
                      <span>{routeSummary(channel, source, spaces)}</span>
                      {channel.status.state === "error" && channel.status.reason ? <span role="alert" className="mt-0.5 block text-on-danger">{channel.status.reason}</span> : null}
                    </>
                  )}
                  control={<Button variant="secondary" size="sm" aria-label={`编辑「${channel.name}」`} onClick={() => setEditing({ source, channel })}>编辑</Button>}
                />
              ));
            })}
          </SettingGroup>
          <p className="flex items-start gap-2 rounded-act-md bg-surface-subtle px-3 py-2.5 text-act-xs leading-relaxed text-text-muted">
            <Info size={14} aria-hidden="true" className="mt-px shrink-0 text-text-faint" />
            <span>定时和 Webhook 是某个 Space 自己的事，在那个 Space 的「设置 › 订阅」里建。</span>
          </p>
        </>
      ) : null}
    </PageShell>
  );
}

/** 已接入的行第二行：「送到 X · 另有 N 个群单独指定 · 不回复」。还没选 Space 就直说。 */
export function routeSummary(channel: ChannelView, source: SourceDefinition, spaces: readonly SpaceSummary[]): string {
  if (!channel.spaceId) return "还没选消息送到哪个 Space";
  const parts = [`送到 ${spaces.find((space) => space.id === channel.spaceId)?.name ?? "已删除的 Space"}`];
  const extra = Object.keys(channel.routes).length;
  if (extra > 0) parts.push(`另有 ${extra} 个${source.channel?.route?.label ?? "群"}单独指定`);
  if (!channel.replyAllowed) parts.push("不回复");
  return parts.join(" · ");
}
