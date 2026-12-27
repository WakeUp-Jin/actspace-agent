import { useEffect, useState, type KeyboardEvent, type ReactNode } from "react";
import { Check } from "lucide-react";
import type { ConnectionModelInput, ModelOverrides, ModelPreviewResult } from "@actspace/shared";
import { modelConnectionsApi } from "../../../api/model-connections";
import { Button } from "../../ui/Button";
import { SettingsInput } from "../SettingsPrimitives";
import { ModelProps, type FieldsChange } from "./ModelProps";
import { withOverride } from "./model-view";

/**
 * 按 ID 添加模型：在模型表最后一行就地展开。填模型 ID（显示名称可选），边输入边预览：
 * 目录里能精确认出的直接填好；只是变体的按最接近的目录模型填（自动沿用，不对可以改）；认不出的留空让用户填。
 * 属性和展开的模型行是同一套，改动只留在草稿里，点「添加」才写进连接。回车添加，Esc 取消。
 */
export function AddModelPanel({ connectionId, relay, onAdd, onCancel }: { connectionId: string; relay: boolean; onAdd: (model: ConnectionModelInput) => Promise<boolean>; onCancel: () => void }) {
  const [apiModel, setApiModel] = useState("");
  const [label, setLabel] = useState("");
  const [overrides, setOverrides] = useState<ModelOverrides | null>(null);
  // 用户点了「不是它」：这个 ID 不再自动沿用相近的目录模型。
  const [noAlias, setNoAlias] = useState(false);
  const [preview, setPreview] = useState<ModelPreviewResult | null>(null);
  const [busy, setBusy] = useState(false);

  const id = apiModel.trim();
  const draft: ModelOverrides = { ...(overrides ?? {}), ...(label.trim() ? { label: label.trim() } : {}) };
  const draftKey = JSON.stringify(draft);
  useEffect(() => {
    if (!id) {
      setPreview(null);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(() => {
      const scoped = JSON.parse(draftKey) as ModelOverrides;
      void modelConnectionsApi.preview({ apiModel: id, connectionId, ...(Object.keys(scoped).length > 0 ? { overrides: scoped } : {}) })
        .then((result) => { if (!cancelled) setPreview(result); })
        .catch(() => { if (!cancelled) setPreview(null); });
    }, 250);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [id, connectionId, draftKey]);

  // 变体（例如带日期后缀）：自动按最接近的目录模型填。
  const near = preview && !preview.effective.aliased && preview.effective.catalog && !preview.effective.catalog.exact ? preview.effective.catalog : null;
  const nearApiModel = near?.apiModel;
  useEffect(() => {
    if (nearApiModel !== undefined && !noAlias && !overrides?.canonical) setOverrides((current) => ({ ...(current ?? {}), canonical: nearApiModel }));
  }, [nearApiModel, noAlias, overrides?.canonical]);

  const changeId = (next: string) => {
    setApiModel(next);
    setNoAlias(false);
    // 换模型时不沿用上一个 ID 的加速能力与付费偏好。
    setOverrides((current) => withOverride(withOverride(current, "canonical", undefined), "fast", undefined));
  };
  const change: FieldsChange = (field, value) => setOverrides((current) => withOverride(current, field, value));
  const effective = preview?.effective ?? null;
  const duplicate = Boolean(preview?.added);
  const ready = Boolean(id && effective && !duplicate);

  const submit = async () => {
    if (!ready || busy) return;
    setBusy(true);
    const ok = await onAdd({ apiModel: id, ...(Object.keys(draft).length > 0 ? { overrides: draft } : {}) });
    setBusy(false);
    if (ok) onCancel();
  };
  const enter = (event: KeyboardEvent) => { if (event.key === "Enter") void submit(); };

  let fill: ReactNode = null;
  if (id && effective) {
    if (duplicate) fill = <p className="text-warning">这个模型已经在列表里了。</p>;
    else if (effective.aliased && effective.catalog) {
      fill = (
        <p className="flex flex-wrap items-center gap-1.5 text-operational">
          <Check size={13} aria-hidden="true" />
          按 {effective.catalog.name} 填好了
          <Button variant="ghost" size="xs" onClick={() => { setNoAlias(true); change("canonical", undefined); }}>不是它</Button>
        </p>
      );
    } else if (effective.catalog?.exact) {
      fill = <p className="flex items-center gap-1.5 text-operational"><Check size={13} aria-hidden="true" />认出来了：{effective.catalog.name}</p>;
    } else fill = <p>目录里没有这个模型。上下文长度决定何时自动压缩，建议填上。</p>;
  }

  return (
    <div className="py-3" onKeyDown={(event) => { if (event.key === "Escape") { event.stopPropagation(); onCancel(); } }}>
      <div className="flex gap-2 max-[600px]:flex-col">
        <SettingsInput width="full" mono autoFocus value={apiModel} onChange={(event) => changeId(event.target.value)} onKeyDown={enter} placeholder="模型 ID" aria-label="模型 ID" className="flex-[1.4]" />
        <SettingsInput width="full" value={label} onChange={(event) => setLabel(event.target.value)} onKeyDown={enter} placeholder="显示名称（可选）" aria-label="显示名称" className="flex-1" />
      </div>
      {fill ? <div className="pt-2 text-act-xs text-text-faint">{fill}</div> : null}
      {ready && effective ? (
        <div className="pt-2">
          <ModelProps relay={relay} effective={effective} hideLabel onChange={change} />
        </div>
      ) : null}
      <div className="mt-2 flex items-center justify-end gap-2">
        <Button variant="ghost" onClick={onCancel}>取消</Button>
        <Button variant="primary" busy={busy} disabled={!ready || busy} onClick={() => void submit()}>添加</Button>
      </div>
    </div>
  );
}
