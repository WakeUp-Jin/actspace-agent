import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Download, Plus, X } from "lucide-react";
import type {
  ConnectionModelInput,
  ConnectionModelView,
  ConnectionProbeResult,
  ConnectionUpdateInput,
  ConnectionView,
  ModelConnectionsView,
  ProbedModel,
  ProviderBalanceSnapshot,
} from "@actspace/shared";
import { modelConnectionsApi } from "../../../api/model-connections";
import { Button } from "../../ui/Button";
import { IconButton } from "../../ui/IconButton";
import { PlainButton } from "../../ui/PlainButton";
import { PageHeader, SETTING_ROWS_CLASS, SettingGroup, SettingRow, StatusDot } from "../SettingsPrimitives";
import { AddModelPanel } from "./AddModelPanel";
import { ConnectionGroup, useSavedFlash } from "./ConnectionForm";
import { ConnectionLogo, connectionStatus } from "./ConnectionListSection";
import { FetchModelsDialog } from "./FetchModelsDialog";
import { ModelRow, ModelTableHead, UndoRow } from "./ModelTable";
import { knownCatalogModels } from "./model-view";
import { ModelsError, useModelsPage } from "./ModelsPage";

const CURRENCY_SYMBOL: Record<string, string> = { CNY: "¥", USD: "$" };
/** 移除后撤销条停留多久，到点才真正移除。 */
const UNDO_MS = 8000;

type PendingRemoval = { model: ConnectionModelView; index: number };

const hasList = (probe: ConnectionProbeResult) => probe.ok && probe.models.length > 0;
function failReason(probe: ConnectionProbeResult): string {
  if (!probe.ok) return probe.message || "连接失败。";
  return probe.listSource === "none" ? "这个服务没有开放模型列表。" : "返回的模型列表是空的。";
}

/**
 * 连接详情：连接本身（每个字段失焦即保存）、模型表、删除。
 * 模型从「获取可用模型」弹窗里勾，或者在表格最后一行按 ID 添加；拿不到列表时直接展开按 ID 添加。
 * 模型一行一个，点开后属性在行下就地展开。移除先在原位给一行撤销，8 秒后（或离开页面、又移除了别的模型时）才真正移除。
 * 新建的连接带着这次的探测结果进来，直接弹出选择窗口。
 */
export function ConnectionDetailPage({ connectionId, initialExpanded, initialProbe }: { connectionId: string; initialExpanded: string | null; initialProbe: ConnectionProbeResult | null }) {
  const { controller, go } = useModelsPage();
  const connection = controller.view!.connections.find((item) => item.connectionId === connectionId)!;
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set(initialExpanded ? [initialExpanded] : []));
  const [pick, setPick] = useState<ConnectionProbeResult | null>(() => (initialProbe && hasList(initialProbe) ? initialProbe : null));
  const [fail, setFail] = useState<string | null>(() => (initialProbe && !hasList(initialProbe) ? failReason(initialProbe) : null));
  const [drafting, setDrafting] = useState(() => Boolean(initialProbe && !hasList(initialProbe)));
  const [fetching, setFetching] = useState(false);
  const fetchTriggerRef = useRef<HTMLButtonElement>(null);
  const [pending, setPending] = useState<PendingRemoval | null>(null);
  const [flashKeys, setFlashKeys] = useState<ReadonlySet<string>>(() => new Set());
  const saved = useSavedFlash();
  const status = connectionStatus(connection);
  const connections = controller.view!.connections;
  const known = useMemo(() => knownCatalogModels(connections), [connections]);

  const pendingRef = useRef(pending);
  pendingRef.current = pending;
  const runRef = useRef(controller.run);
  runRef.current = controller.run;
  const undoTimer = useRef<number | undefined>(undefined);
  const flashTimer = useRef<number | undefined>(undefined);
  const commitRemoval = useCallback((item: PendingRemoval) => void runRef.current(() => modelConnectionsApi.removeModel({ key: item.model.key }), null), []);
  useEffect(() => () => {
    window.clearTimeout(undoTimer.current);
    window.clearTimeout(flashTimer.current);
    if (pendingRef.current) commitRemoval(pendingRef.current);
  }, [commitRemoval]);

  const flash = (keys: string[]) => {
    window.clearTimeout(flashTimer.current);
    setFlashKeys(new Set(keys));
    flashTimer.current = window.setTimeout(() => setFlashKeys(new Set()), 1500);
  };
  // 点击「获取」会先触发输入框失焦。串行保存字段，探测只能使用保存后的连接。
  const saving = useRef<Promise<boolean> | null>(null);
  const routeVersion = useRef(0);
  const update = async (field: string, patch: Omit<ConnectionUpdateInput, "connectionId">) => {
    const changesRoute = ["baseUrl", "apiKey", "protocol", "proxy"].includes(field);
    if (changesRoute) routeVersion.current++;
    const save = async () => {
      const result = await controller.run(() => modelConnectionsApi.update({ connectionId, ...patch }), null);
      if (result.ok) {
        if (changesRoute) setFail(null);
        saved.flash(field);
      }
      return result.ok;
    };
    const pending = saving.current ? saving.current.then(save) : save();
    saving.current = pending;
    try { return await pending; }
    finally { if (saving.current === pending) saving.current = null; }
  };

  const models = connection.models.filter((model) => model.key !== pending?.model.key);
  const remove = (model: ConnectionModelView) => {
    window.clearTimeout(undoTimer.current);
    if (pendingRef.current) commitRemoval(pendingRef.current);
    const next = { model, index: models.findIndex((item) => item.key === model.key) };
    setPending(next);
    setExpanded((current) => toggled(current, model.key, false));
    undoTimer.current = window.setTimeout(() => {
      commitRemoval(next);
      setPending(null);
    }, UNDO_MS);
  };
  const undo = () => {
    window.clearTimeout(undoTimer.current);
    if (pending) flash([pending.model.key]);
    setPending(null);
  };
  const dismissUndo = () => {
    window.clearTimeout(undoTimer.current);
    if (pending) commitRemoval(pending);
    setPending(null);
  };

  const fetchModels = async () => {
    const version = routeVersion.current;
    setFetching(true);
    controller.setError(null);
    try {
      if (saving.current && !(await saving.current)) return;
      if (routeVersion.current !== version) return;
      setFail(null);
      const probe = await modelConnectionsApi.probe({ kind: "saved", connectionId });
      if (routeVersion.current !== version) return;
      await controller.reload();
      if (routeVersion.current !== version) return;
      if (hasList(probe)) setPick(probe);
      else {
        setFail(failReason(probe));
        setDrafting(true);
      }
    } catch (cause) {
      if (routeVersion.current !== version) return;
      setFail(cause instanceof Error ? cause.message : "连接失败。");
      setDrafting(true);
    } finally {
      setFetching(false);
    }
  };
  const addModels = async (inputs: ConnectionModelInput[], savedText: string | null) => {
    const result = await controller.run(() => modelConnectionsApi.addModels({ connectionId, models: inputs }), savedText);
    if (!result.ok) return false;
    flash(addedKeys(result.view, connectionId, inputs));
    return true;
  };
  const savePicked = async (add: ProbedModel[], remove: ConnectionModelView[]) => {
    // 撤销条还在时重新勾选，保留原模型及其覆盖值，避免定时移除覆盖这次保存。
    if (pending && add.some((model) => model.apiModel === pending.model.apiModel)) undo();
    const inputs = add.filter((model) => model.apiModel !== pending?.model.apiModel)
      .map(({ apiModel, providerFacts }) => ({ apiModel, providerFacts }));
    // 先加后删。逐项使用服务端的移除规则，失败就停，已成功的变更由返回的连接视图回显。
    if (inputs.length && !await addModels(inputs, remove.length ? null : "模型已保存")) return false;
    for (const model of remove) {
      const result = await controller.run(() => modelConnectionsApi.removeModel({ key: model.key }), model === remove.at(-1) ? "模型已保存" : null);
      if (!result.ok) return false;
      setExpanded((current) => toggled(current, model.key, false));
    }
    return true;
  };

  const rows = models.map((model) => (
    <ModelRow
      relay={connection.relay}
      key={model.key}
      model={model}
      open={expanded.has(model.key)}
      flash={flashKeys.has(model.key)}
      known={known}
      onToggle={() => setExpanded((current) => toggled(current, model.key, !current.has(model.key)))}
      onSave={(overrides) => void controller.run(() => modelConnectionsApi.updateModel({ key: model.key, overrides }))}
      onRemove={() => remove(model)}
    />
  ));
  if (pending) rows.splice(Math.min(pending.index, rows.length), 0, <UndoRow key="undo" model={pending.model} onUndo={undo} onDismiss={dismissUndo} />);
  const empty = models.length === 0 && !pending && !drafting && !fail;

  return (
    <>
      <PageHeader
        title={connection.label}
        leading={<ConnectionLogo connection={connection} />}
        onBack={() => go({ name: "list" })}
        backLabel="模型"
        description={(
          <>
            <StatusDot tone={status.tone}>{status.label}</StatusDot>
            <span aria-hidden="true">·</span>
            <span>{connection.relay ? "自定义中转" : "官方"}</span>
            {connection.balance && connection.hasApiKey ? <BalanceNote connection={connection} /> : null}
          </>
        )}
      />
      <ModelsError />

      <ConnectionGroup connection={connection} saved={saved} update={update} />

      <SettingGroup
        plain
        title="模型"
        count={models.length > 0 ? models.length : undefined}
        headingLevel={3}
        action={(
          <Button ref={fetchTriggerRef} busy={fetching} disabled={fetching} onClick={() => void fetchModels()}>
            {fetching ? null : <Download size={14} aria-hidden="true" />}
            {fetching ? "正在获取…" : "获取可用模型"}
          </Button>
        )}
      >
        <div>
          {models.length > 0 ? <ModelTableHead /> : null}
          <div className={SETTING_ROWS_CLASS}>
            {fail ? (
              <div role="alert" className="flex items-start gap-2 py-2 text-act-xs leading-relaxed text-warning">
                <span className="min-w-0 flex-1 py-1">没拿到模型列表：{fail}</span>
                <IconButton label="关闭提示" tooltip={false} onClick={() => setFail(null)}><X size={14} aria-hidden="true" /></IconButton>
              </div>
            ) : null}
            {rows}
            {empty ? <div className="py-3 text-act-xs text-text-faint">还没有模型。点「获取可用模型」从服务商的列表里选，或者按 ID 添加。</div> : null}
            {drafting ? (
              <AddModelPanel
                relay={connection.relay}
                connectionId={connectionId}
                onAdd={(input) => addModels([input], "模型已添加")}
                onCancel={() => setDrafting(false)}
              />
            ) : (
              <PlainButton onClick={() => setDrafting(true)} className="flex min-h-9 w-full items-center gap-2 text-act-xs text-text-faint transition-colors hover:text-text-main">
                <Plus size={14} aria-hidden="true" />
                添加模型 ID
              </PlainButton>
            )}
          </div>
        </div>
      </SettingGroup>

      <SettingGroup>
        <DeleteRow onDelete={async () => {
          const result = await controller.run(() => modelConnectionsApi.remove({ connectionId }), "连接已删除");
          if (result.ok) go({ name: "list" });
        }} />
      </SettingGroup>

      {pick ? (
        <FetchModelsDialog
          returnFocus={fetchTriggerRef}
          label={connection.label}
          probe={pick}
          onClose={() => setPick(null)}
          models={models}
          error={controller.error}
          onSave={savePicked}
        />
      ) : null}
    </>
  );
}

function toggled(current: ReadonlySet<string>, key: string, on: boolean): ReadonlySet<string> {
  const next = new Set(current);
  if (on) next.add(key);
  else next.delete(key);
  return next;
}

function addedKeys(view: ModelConnectionsView, connectionId: string, inputs: readonly ConnectionModelInput[]): string[] {
  const ids = new Set(inputs.map((input) => input.apiModel));
  return view.connections.find((item) => item.connectionId === connectionId)?.models.filter((model) => ids.has(model.apiModel)).map((model) => model.key) ?? [];
}

/** 两步删除：第一次点变成「确认删除」，3 秒内不点就复原。 */
function DeleteRow({ onDelete }: { onDelete: () => Promise<void> }) {
  const [armed, setArmed] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const click = () => {
    window.clearTimeout(timer.current);
    if (armed) {
      setArmed(false);
      void onDelete();
      return;
    }
    setArmed(true);
    timer.current = window.setTimeout(() => setArmed(false), 3000);
  };
  return (
    <SettingRow
      title="删除连接"
      description={armed ? "再点一次确认。" : "连接及其模型都会移除，历史会话保留。"}
      control={<Button variant={armed ? "danger-solid" : "danger"} onClick={click}>{armed ? "确认删除" : "删除"}</Button>}
    />
  );
}

function BalanceNote({ connection }: { connection: ConnectionView }) {
  const [balance, setBalance] = useState<ProviderBalanceSnapshot | null>(null);
  const [error, setError] = useState(false);
  const [loading, setLoading] = useState(true);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(false);
    setBalance(null);
    void modelConnectionsApi.getBalance({ connectionId: connection.connectionId })
      .then((result) => { if (!cancelled) setBalance(result); })
      .catch(() => { if (!cancelled) setError(true); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [connection.connectionId, connection.hasApiKey, connection.hasManagementKey, attempt]);
  if (loading || error) {
    return (
      <>
        <span aria-hidden="true">·</span>
        {error ? <span role="alert" className="text-on-danger">余额读取失败</span> : <span role="status">余额读取中…</span>}
        {error || attempt > 0 ? (
          <Button variant="ghost" size="xs" aria-label="重试余额" busy={loading} disabled={loading} onClick={() => setAttempt((value) => value + 1)}>
            重试
          </Button>
        ) : null}
      </>
    );
  }
  const display = balance?.displayBalance;
  if (!display) return null;
  return (
    <>
      <span aria-hidden="true">·</span>
      <span className="tabular-nums">余额 {CURRENCY_SYMBOL[display.currency] ?? ""}{display.amount}</span>
    </>
  );
}
