/**
 * 扩展 › 插件页的「自写插件包」一组，放在内置插件列表上面（`id="plugin-bundles"` 供回退提示点开后定位）。
 *
 * 每个包一行，与内置插件的行同构：名字、插件和工具、替换了哪个内置插件、状态和开关。开关的结果按生效时机提示
 * （下一步生效、空闲后生效、重启后生效；空闲时当场换好的写已生效），失败时显示 Host 给的原因。顶部依次是「等待空闲」「等待重启」和「回退」提示条，
 * 底部是「停用全部自写插件」总开关（写 `tools.customPluginsDisabled`，重启后生效）。
 * 这一组没有新建、编辑、删除插件包的入口：这些都通过对话让 Agent 做。
 */
import { useCallback, useEffect, useState } from "react";
import { ChevronRight } from "lucide-react";
import type { PluginBundleItem, PluginBundlesState } from "@actspace/shared";
import { pluginsApi } from "../../api/plugins";
import { settingsApi } from "../../api/settings";
import { Button } from "../ui/Button";
import { PlainButton } from "../ui/PlainButton";
import { Switch } from "../ui/Switch";
import { RestartAppButton } from "./RestartAppButton";
import { BUNDLE_STATUS_TEXT, TIMING_TEXT, bundleContextNotes, fallbackBanner, firstLine, idleWaitText, outcomeOf, outcomeText, shouldShowFallback, type BundleSwitchOutcome } from "./plugin-bundles-model";
import { cn } from "../ui/cn";

export type PluginBundlesResource = {
  /** 读到之前是 null。 */
  state: PluginBundlesState | null;
  error: string | null;
  reload: () => Promise<void>;
};

/** 读自写插件包的状态；Host 没起来时主进程直接读仓库，所以这里总能拿到。 */
export function usePluginBundles(): PluginBundlesResource {
  const [state, setState] = useState<PluginBundlesState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const reload = useCallback(async () => {
    try {
      setState(await pluginsApi.getBundles());
      setError(null);
    } catch {
      setError("读取自写插件包失败，请重试。");
    }
  }, []);
  useEffect(() => { void reload(); }, [reload]);
  // 主进程没有「状态变了」的推送：等待空闲 / 等待重启的记录在别处（聊天里批准、会话变空闲）写入或清掉，
  // 这一页回到前台时重新读一次，不用开着页面来回切换；读失败这一次不打扰。
  useEffect(() => {
    const refresh = () => { void pluginsApi.getBundles().then((next) => { setState(next); setError(null); }).catch(() => undefined); };
    const onVisible = () => { if (document.visibilityState === "visible") refresh(); };
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", onVisible);
    return () => { window.removeEventListener("focus", refresh); document.removeEventListener("visibilitychange", onVisible); };
  }, []);
  return { state, error, reload };
}

const STATUS_CLASS: Record<PluginBundleItem["status"], string> = {
  running: "text-success",
  failed: "text-on-danger",
  disabled: "text-text-faint",
  "not-loaded": "text-text-faint",
};

const CHIP = "whitespace-nowrap rounded-full px-2 py-px text-act-xxs";

function Banner({ tone, children }: { tone: "warning" | "danger"; children: React.ReactNode }) {
  return <div className={cn("flex flex-col gap-1.5 px-3.5 py-3", tone === "danger" ? "bg-danger-soft text-on-danger" : "bg-warning-soft text-on-warning")}>{children}</div>;
}

function RestartBanner({ pending }: { pending: NonNullable<PluginBundlesState["pendingRestart"]> }) {
  return (
    <Banner tone="warning">
      <div className="flex items-center gap-3">
        <div className="min-w-0 flex-1">
          <p className="text-act-sm font-medium">有 1 项修改在等待重启</p>
          <p className="text-act-xs">{pending.edit} 重启后生效。</p>
        </div>
        <RestartAppButton />
      </div>
    </Banner>
  );
}

function IdleBanner({ pending, users }: { pending: NonNullable<PluginBundlesState["pendingIdle"]>; users: number | undefined }) {
  return (
    <Banner tone="warning">
      <div className="flex items-center gap-3">
        <div className="min-w-0 flex-1">
          <p className="text-act-sm font-medium">有 1 项修改在等待空闲</p>
          <p className="text-act-xs">{idleWaitText(pending, users)}</p>
        </div>
        <RestartAppButton />
      </div>
    </Banner>
  );
}

function FallbackBanner({ state }: { state: PluginBundlesState }) {
  const [open, setOpen] = useState(false);
  const banner = fallbackBanner(state.fallback!, state.level, state.fallbackEdit);
  return (
    <Banner tone="danger">
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <p className="text-act-sm font-medium">{banner.title}</p>
          <p className="text-act-xs">{banner.sub}</p>
        </div>
        <PlainButton
          aria-expanded={open}
          onClick={() => setOpen((current) => !current)}
          className="flex shrink-0 items-center gap-1 rounded-act-sm text-act-xs"
        >
          <ChevronRight size={12} aria-hidden="true" className={cn("shrink-0 transition-transform", open && "rotate-90")} />
          {open ? "收起完整错误" : "查看完整错误"}
        </PlainButton>
      </div>
      <p className="text-act-xs">错误：{banner.first}</p>
      {open ? <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-words rounded-act-sm bg-surface px-2.5 py-2 font-mono text-act-xxs text-text-main">{banner.full}</pre> : null}
      <p className="text-act-xs">下一步：让 Agent 用 <code className="font-mono">harness_inspect</code> 查看并修复。</p>
    </Banner>
  );
}

function BundleRow({ bundle, state, outcome, pending, titleOf, replaces, onToggle }: {
  bundle: PluginBundleItem;
  state: PluginBundlesState;
  outcome: BundleSwitchOutcome | undefined;
  pending: boolean;
  titleOf: (builtinId: string) => string;
  replaces: string[];
  onToggle: (bundle: PluginBundleItem, enabled: boolean) => void;
}) {
  // 总开关打开后（或这次启动本来就只加载内置）这些包不再生效，行变淡、开关不可用。
  const allOff = state.customDisabled;
  const stopsOnRestart = state.customDisabled && !state.customDisabledAtStart && bundle.status === "running";
  const statusText = stopsOnRestart ? "重启后停用" : BUNDLE_STATUS_TEXT[bundle.status];
  const tools = bundle.plugins.flatMap((plugin) => plugin.tools);
  return (
    <div className={allOff ? "opacity-60" : undefined} data-bundle={bundle.name}>
      <div className="flex items-center gap-3.5 px-3.5 py-3">
        <div className="min-w-0 flex-1">
          <div className="text-act-sm font-medium text-text-main">{bundle.name}</div>
          <div className="mt-px flex flex-wrap items-center gap-x-2 gap-y-1 text-act-xs text-text-faint">
            {bundle.plugins.map((plugin) => <span key={`${plugin.side}/${plugin.folder}`} className="font-mono">{plugin.folder}</span>)}
            {tools.map((tool) => <span key={tool} className={cn(CHIP, "bg-surface-subtle font-mono text-text-muted")}>{tool}</span>)}
            {replaces.map((id) => <span key={id}>替换内置 {titleOf(id)}</span>)}
            {bundleContextNotes(bundle).map((note) => <span key={note}>{note}</span>)}
          </div>
          {bundle.status === "failed" && bundle.failure ? <p className="mt-px text-act-xs text-on-danger">{firstLine(bundle.failure.message)}</p> : null}
        </div>
        {outcome?.kind === "effective" ? <span className={cn(CHIP, outcome.timing === "restart" || (outcome.timing === "idle" && !outcome.done) ? "bg-warning-soft text-on-warning" : "bg-surface-subtle text-text-muted")}>{outcomeText(outcome)}</span> : null}
        <span className={cn("whitespace-nowrap text-act-xxs", STATUS_CLASS[bundle.status])}>{statusText}</span>
        <Switch checked={bundle.enabled} disabled={pending || allOff} onChange={(next) => onToggle(bundle, next)} ariaLabel={bundle.name} />
      </div>
      {outcome?.kind === "failed" ? (
        <div role="alert" className="mx-3.5 mb-3 flex flex-col gap-1 text-act-xs text-on-danger">
          {outcome.failures.map((failure, index) => (
            <p key={index}>{failure.message}{failure.judgement ? `（${failure.judgement}）` : ""}</p>
          ))}
        </div>
      ) : null}
    </div>
  );
}

export function PluginBundlesGroup({ resource, query = "", titleOf }: { resource: PluginBundlesResource; query?: string; titleOf: (builtinId: string) => string }) {
  const { state, error, reload } = resource;
  const [pendingBundle, setPendingBundle] = useState<string | null>(null);
  const [outcomes, setOutcomes] = useState<Record<string, BundleSwitchOutcome>>({});
  const [masterPending, setMasterPending] = useState(false);
  const [masterError, setMasterError] = useState<string | null>(null);

  const toggleBundle = async (bundle: PluginBundleItem, enabled: boolean) => {
    setPendingBundle(bundle.name);
    setOutcomes((current) => { const { [bundle.name]: _dropped, ...rest } = current; return rest; });
    try {
      const outcome = outcomeOf(await pluginsApi.setBundleEnabled({ bundle: bundle.name, enabled }));
      setOutcomes((current) => ({ ...current, [bundle.name]: outcome }));
    } catch {
      setOutcomes((current) => ({ ...current, [bundle.name]: { kind: "failed", failures: [{ message: "保存失败，请重试。开关状态未更改。" }], nextStep: "" } }));
    } finally {
      setPendingBundle(null);
      await reload();
    }
  };

  const toggleMaster = async (next: boolean) => {
    setMasterPending(true);
    setMasterError(null);
    try {
      const patch = { customPluginsDisabled: next };
      let snapshot = await settingsApi.getV4();
      let result = await settingsApi.updateV4({ expectedRevision: snapshot.revision, namespace: "tools", patch });
      if ("latest" in result) {
        snapshot = result.latest;
        result = await settingsApi.updateV4({ expectedRevision: snapshot.revision, namespace: "tools", patch });
      }
      if ("latest" in result) throw new Error(result.message);
      await reload();
    } catch {
      setMasterError("保存失败，请重试。开关状态未更改。");
    } finally {
      setMasterPending(false);
    }
  };

  const needle = query.trim().toLowerCase();
  const bundles = (state?.bundles ?? []).filter((bundle) => !needle || bundle.name.toLowerCase().includes(needle));
  if (needle !== "" && bundles.length === 0 && !error) return null;

  const body = error ? (
    <div role="alert" className="flex items-center gap-3 px-3.5 py-3 text-act-sm text-text-faint">
      {error}
      <Button size="xs" onClick={() => void reload()}>重试</Button>
    </div>
  ) : state === null ? (
    <p role="status" className="px-3.5 py-3 text-act-sm text-text-faint">加载自写插件包中…</p>
  ) : (
    <>
      {state.pendingIdle ? <IdleBanner pending={state.pendingIdle} users={state.harnessUsers} /> : null}
      {state.pendingRestart ? <RestartBanner pending={state.pendingRestart} /> : null}
      {shouldShowFallback(state) ? <FallbackBanner state={state} /> : null}
      {state.bundles.length === 0 ? <p className="px-3.5 py-3 text-act-sm text-text-faint">暂无自写插件包</p> : bundles.map((bundle) => (
        <BundleRow
          key={bundle.name}
          bundle={bundle}
          state={state}
          outcome={outcomes[bundle.name]}
          pending={pendingBundle === bundle.name}
          titleOf={titleOf}
          replaces={state.builtinMarks.filter((mark) => mark.replacedBy === bundle.name).map((mark) => mark.id)}
          onToggle={(row, next) => void toggleBundle(row, next)}
        />
      ))}
      {state.bundles.length > 0 && needle === "" ? (
        <div className="px-3.5 py-3">
          <div className="flex items-center gap-3.5">
            <div className="min-w-0 flex-1">
              <div className="text-act-sm font-medium text-text-main">停用全部自写插件</div>
              <p className="mt-px text-act-xs text-text-faint">打开后只加载内置插件，重启后生效。自写插件包的文件不会被删除。</p>
            </div>
            {state.customDisabled !== state.customDisabledAtStart ? <span className={cn(CHIP, "bg-warning-soft text-on-warning")}>{TIMING_TEXT.restart}</span> : null}
            {state.customDisabled !== state.customDisabledAtStart ? <RestartAppButton /> : null}
            <Switch checked={state.customDisabled} disabled={masterPending} onChange={(next) => void toggleMaster(next)} ariaLabel="停用全部自写插件" />
          </div>
          {masterError ? <p role="alert" className="mt-1 text-act-xs text-on-danger">{masterError}</p> : null}
        </div>
      ) : null}
    </>
  );

  return (
    <section id="plugin-bundles" aria-label="自写插件包" className="flex flex-col gap-2">
      <div className="flex items-baseline gap-2.5 px-1">
        <h2 className="text-act-md font-semibold text-text-main">自写插件包</h2>
        <span className="text-act-xs text-text-faint">{state?.bundles.length ?? 0}</span>
      </div>
      <div className="divide-y divide-line overflow-hidden rounded-act-lg border border-line bg-surface">{body}</div>
    </section>
  );
}
