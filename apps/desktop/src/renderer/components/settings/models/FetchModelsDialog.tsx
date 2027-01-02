import { useMemo, useState, type RefObject } from "react";
import { Search } from "lucide-react";
import type { ConnectionModelView, ConnectionProbeResult, ProbedModel } from "@actspace/shared";
import { Button } from "../../ui/Button";
import { CheckMark } from "../../ui/Checkbox";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "../../ui/Dialog";
import { SettingsInput } from "../SettingsPrimitives";
import { FamilyMark } from "./model-fields";
import { PURPOSES, formatPrice, formatTokens } from "./model-view";

/** 只记录用户改动的候选项。已安装状态跟随连接视图，部分保存失败后重试只提交剩余差异。 */
export function FetchModelsDialog({ label, probe, models, error, onClose, onSave, returnFocus }: {
  label: string;
  probe: ConnectionProbeResult;
  models: readonly ConnectionModelView[];
  error: string | null;
  onClose: () => void;
  onSave: (add: ProbedModel[], remove: ConnectionModelView[]) => Promise<boolean>;
  returnFocus: RefObject<HTMLElement | null>;
}) {
  const [query, setQuery] = useState("");
  const [changes, setChanges] = useState(() => new Map<string, boolean>());
  const [busy, setBusy] = useState(false);
  const q = query.trim().toLowerCase();
  const visible = useMemo(
    () => probe.models.filter((model) => !q || model.apiModel.toLowerCase().includes(q) || model.effective.label.toLowerCase().includes(q)),
    [probe.models, q],
  );
  const installed = new Set(models.map((model) => model.apiModel));
  const checked = ({ apiModel }: ProbedModel) => changes.get(apiModel) ?? installed.has(apiModel);
  const allOn = visible.length > 0 && visible.every(checked);
  const count = probe.models.filter(checked).length;
  const add = probe.models.filter((model) => changes.get(model.apiModel) && !installed.has(model.apiModel));
  const remove = models.filter((model) => changes.get(model.apiModel) === false);
  const affected = PURPOSES.filter(({ id }) => remove.some((model) => model.usedBy.includes(id)));
  const summary = [
    `已选 ${count} 个`,
    add.length > 0 && `添加 ${add.length} 个`,
    remove.length > 0 && `移除 ${remove.length} 个`,
  ].filter(Boolean).join(" · ");

  const select = (items: ProbedModel[], on: boolean) => setChanges((current) => {
    const next = new Map(current);
    for (const { apiModel } of items) {
      if (installed.has(apiModel) === on) next.delete(apiModel);
      else next.set(apiModel, on);
    }
    return next;
  });
  const save = async () => {
    setBusy(true);
    const ok = await onSave(add, remove);
    setBusy(false);
    if (ok) onClose();
  };

  const total = probe.models.length;
  const description = probe.listSource === "catalog" ? `${label} · 模型目录中的 ${total} 个模型` : `${label} · ${total} 个模型`;

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !busy) onClose(); }}>
      <DialogContent size="lg" withDescription returnFocus={returnFocus} className="flex max-h-[min(640px,86vh)] flex-col overflow-hidden">
        <div className="px-5 pb-1.5 pt-[18px]">
          <DialogTitle className="text-act-lg font-semibold text-text-main">选择可用模型</DialogTitle>
          <DialogDescription className="mt-1 text-act-xs text-text-muted">{description}</DialogDescription>
        </div>
        <div className="flex items-center gap-2 px-5 py-2.5">
          <span className="relative min-w-0 flex-1">
            <Search size={14} aria-hidden="true" className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-text-faint" />
            <SettingsInput width="full" autoFocus value={query} onChange={(event) => setQuery(event.target.value)} placeholder="搜索模型名称或 ID" aria-label="搜索模型" className="pl-8" />
          </span>
          <Button variant="ghost" disabled={busy || visible.length === 0} onClick={() => select(visible, !allOn)}>{allOn ? "取消全选" : "全选"}</Button>
        </div>
        <div className="min-h-[120px] flex-1 overflow-y-auto border-t border-line/60 px-3 pb-2 pt-0.5">
          {visible.length > 0 ? visible.map((model) => {
            const on = checked(model);
            const added = installed.has(model.apiModel);
            const meta = [
              model.effective.contextWindow ? formatTokens(model.effective.contextWindow) : "",
              model.effective.rates ? `${formatPrice(model.effective.rates.input)} / ${formatPrice(model.effective.rates.output)}` : "",
            ].filter(Boolean).join(" · ");
            // 整行是一个勾选框（和用途选择器的行一样），Button 的尺寸和内边距放不下 mark、名称、ID 和摘要，所以用原生按钮。
            return (
              <button
                key={model.apiModel}
                type="button"
                role="checkbox"
                aria-checked={on}
                disabled={busy}
                aria-label={model.effective.label}
                onClick={() => select([model], !on)}
                className="flex min-h-[42px] w-full items-center gap-2.5 rounded-act-md px-2 text-left hover:bg-hover-overlay focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus-ring/30"
              >
                <CheckMark checked={on} />
                <FamilyMark model={model} />
                <span title={model.effective.label} className="min-w-0 truncate text-act-sm text-text-main">{model.effective.label}</span>
                {model.effective.label !== model.apiModel ? <span title={model.apiModel} className="min-w-0 shrink-[999] truncate font-mono text-act-xxs text-text-faint">{model.apiModel}</span> : null}
                <span className="flex-1" />
                {added || on
                  ? <span className="shrink-0 whitespace-nowrap text-act-xxs text-text-faint">{!on ? "待移除" : added ? "已添加" : "待添加"}</span>
                  : <span className="whitespace-nowrap text-act-xs text-text-faint max-[600px]:hidden">{meta}</span>}
              </button>
            );
          }) : (
            <p className="px-2.5 py-7 text-center text-act-xs text-text-faint">没有匹配的模型。</p>
          )}
        </div>
        {affected.length > 0 ? <p className="px-5 pb-2 text-act-xs text-warning">移除将影响{affected.map(({ label }) => `「${label}」`).join("、")}的模型设置。</p> : null}
        {error ? <p role="alert" className="px-5 pb-2 text-act-xs text-on-danger">{error}</p> : null}
        <div className="flex items-center gap-2 border-t border-line/60 px-5 py-3">
          <span className="flex-1 text-act-xs tabular-nums text-text-faint">{summary}</span>
          <Button variant="ghost" size="md" disabled={busy} onClick={onClose}>取消</Button>
          <Button variant="primary" size="md" busy={busy} disabled={busy || (!add.length && !remove.length)} onClick={() => void save()}>{busy ? "保存中…" : "保存"}</Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
