import { RefreshCw } from "lucide-react";
import { Button } from "../../ui/Button";
import { Select, type SelectOption } from "../../ui/Select";
import { ROUTE_DEFAULT, ROUTE_GONE, routeHint, routeTitle } from "./channel-copy";
import type { RouteItem } from "./channel-form-model";

/** 可选项现在的状态：`waiting` 还没取（写提示），`loading` 取的路上，`error` 取失败（写原因），`ready` 取到了。 */
export type RouteListState =
  | { readonly status: "waiting"; readonly text: string }
  | { readonly status: "loading" }
  | { readonly status: "error"; readonly message: string }
  | { readonly status: "ready" };

/**
 * 「按群指定 / 按仓库指定」（V1-07 第 7.2 节）：每个群或仓库一行，右边下拉，第一项「跟默认走」，后面是各个 Space。
 * 右上角「刷新」只有能去问来源的（飞书）才有。
 */
export function ChannelRoutes({ label, list, items, routes, spaceOptions, onChange, onRefresh }: {
  /** 界面上的「群」「仓库」。 */
  label: string;
  list: RouteListState;
  items: readonly RouteItem[];
  routes: Readonly<Record<string, string>>;
  spaceOptions: readonly SelectOption[];
  onChange: (key: string, spaceId: string) => void;
  onRefresh?: () => void;
}) {
  const options: SelectOption[] = [{ value: "", label: ROUTE_DEFAULT }, ...spaceOptions];
  const title = routeTitle(label);
  return (
    <section aria-label={title} className="flex min-w-0 flex-col gap-1.5">
      <div className="flex min-h-7 items-center justify-between gap-2">
        <h4 className="text-act-xs font-medium text-text-main">{title}</h4>
        {onRefresh ? (
          <Button variant="ghost" size="xs" busy={list.status === "loading"} disabled={list.status === "loading"} onClick={onRefresh}>
            {list.status === "loading" ? null : <RefreshCw size={12} aria-hidden="true" />}刷新
          </Button>
        ) : null}
      </div>
      <div className="divide-y divide-line/60 overflow-hidden rounded-act-md border border-line bg-surface">
        {list.status === "waiting" ? <p className="px-3 py-3 text-act-xs leading-relaxed text-text-muted">{list.text}</p> : null}
        {list.status === "loading" && items.length === 0 ? <p role="status" className="px-3 py-3 text-act-xs text-text-faint">加载中…</p> : null}
        {list.status === "error" ? <p role="alert" className="px-3 py-3 text-act-xs leading-relaxed text-on-danger">{list.message}</p> : null}
        {list.status === "ready" && items.length === 0 ? <p className="px-3 py-3 text-act-xs text-text-muted">没有可以指定的{label}。</p> : null}
        {items.map((item) => (
          <div key={item.key} className="flex items-center gap-2.5 px-3 py-2 max-[600px]:flex-col max-[600px]:items-start">
            <div className="min-w-0 flex-1">
              <p className="truncate text-act-sm font-medium text-text-main" title={item.label}>{item.label}</p>
              {item.gone ? <p className="text-act-xs text-text-faint">{ROUTE_GONE}</p> : null}
            </div>
            <Select
              value={routes[item.key] ?? ""}
              onValueChange={(next) => onChange(item.key, next)}
              options={options}
              ariaLabel={`${item.label} 送到`}
              className="w-[210px] shrink-0 max-[600px]:w-full"
            />
          </div>
        ))}
      </div>
      <p className="text-act-xs leading-relaxed text-text-muted">{routeHint(label)}</p>
    </section>
  );
}
