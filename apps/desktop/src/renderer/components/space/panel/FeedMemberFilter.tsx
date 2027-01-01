import { Check, X } from "lucide-react";
import { useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import type { SpaceDetail } from "@actspace/shared";
import { Button } from "../../ui/Button";
import { IconButton } from "../../ui/IconButton";
import { PlainButton } from "../../ui/PlainButton";
import { Popover, PopoverContent, PopoverTrigger } from "../../ui/Popover";
import { Tooltip, TooltipContent, TooltipTrigger } from "../../ui/Tooltip";
import { cn } from "../../ui/cn";
import { COORD_TAB, resolveParty, type SpaceEvent, type TabKey } from "../model/space-selectors";
import { partyName } from "./feed-model";
import { PartyAvatar } from "./PartyAvatar";

type Props = {
  detail: SpaceDetail;
  filter: readonly TabKey[];
  events: readonly SpaceEvent[];
  partial: boolean;
  onToggle: (key: TabKey) => void;
  onClear: () => void;
};

function membersOf(detail: SpaceDetail, filter: readonly TabKey[]) {
  const statuses = new Map(detail.members.map((member) => [member.agentId, member.status]));
  statuses.set(COORD_TAB, detail.coordinator.status);
  // 成员删掉后，当前标签上已选的头像仍可取消。
  return [...new Set([COORD_TAB, ...statuses.keys(), ...filter])].map((key) => {
    const party = resolveParty(detail, key === COORD_TAB ? { kind: "coordinator" } : { kind: "agent", agentId: key });
    const name = partyName(party);
    const awaiting = statuses.get(key) === "awaiting-decision";
    return { key, party, name, awaiting, label: awaiting ? `${name} · 等你决定` : name };
  });
}

type Member = ReturnType<typeof membersOf>[number];

// 快捷头像占 32px，溢出时留 40px 给 +N。选中隐藏成员只替换末尾未选的头像。
function visibleMembers(members: readonly Member[], filter: readonly TabKey[], width: number) {
  if (members.length * 32 <= width) return members;
  const visible = members.slice(0, Math.max(2, Math.floor((width - 40) / 32)));
  for (const key of filter) {
    if (visible.some((member) => member.key === key)) continue;
    const member = members.find((item) => item.key === key);
    const slot = visible.findLastIndex((item) => !filter.includes(item.key));
    if (member && slot >= 0) visible[slot] = member;
  }
  return visible;
}

function MemberList({ members, events, filter, detail, partial, onToggle, onClear, close }: Props & {
  members: readonly Member[];
  close: () => void;
}) {
  const [query, setQuery] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const counts = useMemo(() => {
    const result = new Map<TabKey, number>();
    for (const event of events) {
      for (const key of new Set(event.involves)) result.set(key, (result.get(key) ?? 0) + 1);
    }
    return result;
  }, [events]);
  const needle = query.trim().toLowerCase();
  const matches = members.filter((member) => member.name.toLowerCase().includes(needle));
  const choose = (key: TabKey) => {
    onToggle(key);
    if (filter.length === 1 && !filter.includes(key)) { close(); return; }
    setQuery("");
    input.current?.focus();
  };
  const navigate = (event: KeyboardEvent) => {
    if (event.nativeEvent.isComposing) return;
    if (event.target === input.current && event.key === "Enter") {
      event.preventDefault();
      if (matches[0]) choose(matches[0].key);
      return;
    }
    if (event.target === input.current && (event.key === "Home" || event.key === "End")) return;
    const buttons = Array.from(list.current?.querySelectorAll("button") ?? []);
    if (!buttons.length) return;
    const index = buttons.indexOf(event.target as HTMLButtonElement);
    const last = buttons.length - 1;
    let next: number;
    switch (event.key) {
      case "ArrowDown": next = index === last ? 0 : index + 1; break;
      case "ArrowUp": next = index <= 0 ? last : index - 1; break;
      case "Home": next = 0; break;
      case "End": next = last; break;
      default: return;
    }
    event.preventDefault();
    buttons[next]?.focus();
  };
  return (
    <PopoverContent align="end" aria-label="筛选成员" onKeyDown={navigate}
      className="flex max-h-[min(440px,var(--radix-popover-content-available-height))] w-80 flex-col">
      <div className="flex items-center gap-1 border-b border-line px-2 py-1">
        <input ref={input} value={query} onChange={(event) => setQuery(event.target.value)} placeholder="搜索成员" aria-label="搜索成员"
          className="h-8 min-w-0 flex-1 rounded-act-sm px-2 text-act-sm outline-none placeholder:text-text-faint focus-visible:ring-1 focus-visible:ring-focus-ring" />
        {query && <IconButton label="清空搜索" onClick={() => { setQuery(""); input.current?.focus(); }}><X size={14} /></IconButton>}
      </div>
      <div ref={list} className="min-h-0 overflow-y-auto overscroll-contain p-1">
        {!matches.length && <p className="py-4 text-center text-act-xs text-text-faint">没有匹配的成员</p>}
        {matches.map((member) => {
          const selected = filter.includes(member.key);
          return (
            <PlainButton key={member.key} aria-pressed={selected} title={member.label}
              onClick={() => choose(member.key)} className={cn("flex w-full items-center gap-2 rounded-act-sm px-2 py-2 hover:bg-hover-overlay", selected && "bg-selected")}>
              <PartyAvatar party={member.party} spaceAvatar={detail.space.avatar} size={22} awaiting={member.awaiting} />
              <span className="min-w-0 flex-1 truncate text-act-sm">{member.name}</span>
              <span className="text-act-xs tabular-nums text-text-faint">{counts.get(member.key) ?? 0}{partial && "+"}<span className="sr-only"> 条动态</span></span>
              <span className="size-4">{selected && <Check size={16} aria-hidden />}</span>
            </PlainButton>
          );
        })}
      </div>
      <div className="flex items-center gap-1 border-t border-line p-2">
        <span className="mr-auto pl-1 text-act-xs text-text-muted">{["可选两人看双方往来", "再选一人看双方往来", "仅看双方直接往来"][filter.length]}</span>
        {filter.length > 0 && <Button variant="ghost" size="xs" onClick={() => { onClear(); input.current?.focus(); }}>清除筛选</Button>}
        <Button variant="primary" size="xs" onClick={close}>完成</Button>
      </div>
    </PopoverContent>
  );
}

export function FeedMemberFilter(props: Props) {
  const { detail, filter, onToggle, onClear } = props;
  const strip = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(192);
  const [open, setOpen] = useState(false);
  useLayoutEffect(() => {
    const element = strip.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setWidth(entry.contentRect.width);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const members = useMemo(() => membersOf(detail, filter), [detail, filter]);
  const visible = visibleMembers(members, filter, width);
  const more = members.length - visible.length;
  // 拉宽面板后全员可见，关掉浮层，避免留下「+0」。
  useLayoutEffect(() => {
    if (more === 0) setOpen(false);
  }, [more]);
  return (
    <>
      <div className="flex w-10 shrink-0 justify-center">
        {filter.length ? (
          <IconButton label="看全部" onClick={onClear}><X size={16} /></IconButton>
        ) : (
          <Button variant="tonal" size="xs" aria-pressed onClick={onClear}>全部</Button>
        )}
      </div>
      <div ref={strip} className="flex min-w-0 flex-1 items-center">
        {visible.map((member) => {
          const pressed = filter.includes(member.key);
          return (
            <Tooltip key={member.key}>
              <TooltipTrigger asChild>
                <PlainButton aria-pressed={pressed} aria-label={member.name} data-filter-chip={member.key}
                  className={cn("inline-grid size-8 shrink-0 place-items-center rounded-act-md hover:bg-hover-overlay",
                    !!filter.length && !pressed && "opacity-50 hover:opacity-100 focus-visible:opacity-100")}
                  onClick={() => onToggle(member.key)}>
                  <PartyAvatar party={member.party} spaceAvatar={detail.space.avatar} size={22} awaiting={member.awaiting}
                    className={pressed ? "rounded-act-md ring-2 ring-text-main ring-offset-2 ring-offset-surface" : ""} />
                </PlainButton>
              </TooltipTrigger>
              <TooltipContent>{member.label}</TooltipContent>
            </Tooltip>
          );
        })}
        {more > 0 && (
          <Popover open={open} onOpenChange={setOpen}>
            <PopoverTrigger asChild>
              <Button size="xs" variant="ghost" className="w-10" aria-label={`+${more}，搜索全部成员`}>+{more}</Button>
            </PopoverTrigger>
            {open && <MemberList {...props} members={members} close={() => setOpen(false)} />}
          </Popover>
        )}
      </div>
    </>
  );
}
