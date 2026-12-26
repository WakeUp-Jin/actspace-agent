import { ChevronDown, ChevronRight, X } from "lucide-react";
import type { ConnectionModelView, ModelOverrides } from "@actspace/shared";
import { Button } from "../../ui/Button";
import { cn } from "../../ui/cn";
import { IconButton } from "../../ui/IconButton";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "../../ui/Menu";
import { ROW_HOVER_CLASS } from "../SettingsPrimitives";
import { FamilyMark } from "./model-fields";
import { ModelProps, type FieldsChange } from "./ModelProps";
import { PURPOSES, formatPrice, formatTokens, modelNote, modelRowSummary, unknownNote, withOverride, type KnownModel } from "./model-view";

/** 模型表的列：名称、上下文、输入价、输出价、展开箭头。窄屏只留名称和箭头，数字折到名称下面一行。 */
const MODEL_COLS = "grid grid-cols-[minmax(0,1fr)_64px_64px_64px_28px] items-center gap-x-2 max-[600px]:grid-cols-[minmax(0,1fr)_28px]";
const ROW_FLASH = "animate-[settings-row-flash_1.6s_ease-out] motion-reduce:animate-none";
const CELL = "text-right text-act-xs tabular-nums max-[600px]:hidden";

/** 表头只是给眼睛看的列名；读屏靠每格里的隐藏前缀。 */
export function ModelTableHead() {
  return (
    <div aria-hidden="true" className={cn(MODEL_COLS, "h-7 text-act-xxs text-text-subtle max-[600px]:hidden")}>
      <span />
      <span className="text-right">上下文</span>
      <span className="text-right">输入</span>
      <span className="text-right">输出</span>
      <span />
    </div>
  );
}

function Cell({ name, value }: { name: string; value: string }) {
  return (
    <span className={cn(CELL, value === "—" ? "text-text-subtle" : "text-text-muted")}>
      <span className="sr-only">{name} </span>
      {value}
    </span>
  );
}

/**
 * 连接里的一个模型：一行表格，整行可以点开，属性在行下就地展开，每项失焦就保存。
 * 目录里没有的模型在展开区顶上给一句提示；有相近的目录模型时可以一键按它填，否则从用户已有的目录模型里挑一个参照。
 */
export function ModelRow({ model, relay, open, flash, known, onToggle, onSave, onRemove }: {
  model: ConnectionModelView;
  relay: boolean;
  open: boolean;
  flash: boolean;
  /** 「参照已知模型填」的候选。 */
  known: readonly KnownModel[];
  onToggle: () => void;
  onSave: (overrides: ModelOverrides | null) => void;
  onRemove: () => void;
}) {
  const { effective } = model;
  const note = modelNote(effective);
  const unknown = unknownNote(effective) !== null;
  const panelId = `model-row-${model.key}`;
  const change: FieldsChange = (field, value) => onSave(withOverride(model.overrides, field, value));
  const suggestion = effective.catalog && !effective.catalog.exact ? effective.catalog : null;
  // 相近的目录模型就是它本身的另一个版本，名字跟着目录走；参照的是另一个模型，只借上下文、价格和能力，名字留着自己的。
  const refer = (apiModel: string) => onSave({ ...withOverride(model.overrides, "canonical", apiModel), label: effective.label });
  const unrefer = () => {
    const next = withOverride(model.overrides, "canonical", undefined);
    onSave(next?.label === model.apiModel ? withOverride(next, "label", undefined) : next);
  };
  const summary = modelRowSummary(effective);

  return (
    <div className={flash ? ROW_FLASH : undefined}>
      {/* 行本身只是鼠标的大点击区；键盘和读屏用行尾的展开按钮。 */}
      <div className={cn(MODEL_COLS, ROW_HOVER_CLASS, "min-h-9 cursor-pointer py-1 hover:before:opacity-100")} onClick={onToggle}>
        <div className="min-w-0">
          <div className="flex min-w-0 items-center gap-2">
            <FamilyMark model={model} />
            <span title={effective.label} className="min-w-0 truncate text-act-sm text-text-main">{effective.label}</span>
            {effective.label !== model.apiModel ? <span title={model.apiModel} className="min-w-0 shrink-[999] truncate font-mono text-act-xxs text-text-subtle max-[600px]:hidden">{model.apiModel}</span> : null}
            {note ? <span className="shrink-0 whitespace-nowrap text-act-xxs text-text-faint">{note}</span> : null}
          </div>
          {summary ? <div className="hidden pl-6 text-act-xs tabular-nums text-text-faint max-[600px]:block">{summary}</div> : null}
        </div>
        <Cell name="上下文" value={formatTokens(effective.contextWindow)} />
        <Cell name="输入价格" value={formatPrice(effective.rates?.input)} />
        <Cell name="输出价格" value={formatPrice(effective.rates?.output)} />
        <IconButton
          label={`${open ? "收起" : "展开"} ${effective.label}`}
          tooltip={false}
          aria-expanded={open}
          aria-controls={open ? panelId : undefined}
          className="justify-self-end"
          onClick={(event) => { event.stopPropagation(); onToggle(); }}
        >
          <ChevronRight size={14} aria-hidden="true" className={cn("transition-transform duration-(--motion-fast) motion-reduce:transition-none", open && "rotate-90")} />
        </IconButton>
      </div>

      {open ? (
        <div id={panelId} className="pb-4 pl-6 pt-1 max-[600px]:pl-0">
          {unknown ? (
            <div className="mb-2 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-act-md bg-surface-subtle px-3 py-2 text-act-xs leading-relaxed text-text-muted">
              <span className="min-w-0 flex-1 basis-60">
                {suggestion ? `像是 ${suggestion.name} 的日期版本，目录里没有单独的条目。` : "目录里没有这个模型。"}
                上下文长度决定何时自动压缩，建议填上。
              </span>
              {suggestion
                ? <Button size="xs" onClick={() => change("canonical", suggestion.apiModel)}>按 {suggestion.name} 填</Button>
                : <ReferenceMenu known={known} onPick={refer} />}
            </div>
          ) : null}
          <ModelProps relay={relay} effective={effective} apiModel={model.apiModel} onChange={change} />
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <Button variant="danger" size="xs" aria-label={`移除 ${effective.label}`} onClick={onRemove}>移除模型</Button>
            {effective.aliased && effective.catalog ? (
              <Button variant="ghost" size="xs" onClick={unrefer}>不按 {effective.catalog.name} 填</Button>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}

/** 「参照已知模型填」：从用户别的连接里目录认得的模型中挑一个，把这个模型当成它。一个都没有时不出现。 */
function ReferenceMenu({ known, onPick }: { known: readonly KnownModel[]; onPick: (apiModel: string) => void }) {
  if (known.length === 0) return null;
  return (
    <Menu>
      <MenuTrigger asChild>
        <Button size="xs">
          参照已知模型填
          <ChevronDown size={12} aria-hidden="true" />
        </Button>
      </MenuTrigger>
      <MenuContent align="end" className="max-h-[min(280px,var(--radix-dropdown-menu-content-available-height))] min-w-[180px]">
        {known.map((item) => (
          <MenuItem key={item.apiModel} onSelect={() => onPick(item.apiModel)}>{item.name}</MenuItem>
        ))}
      </MenuContent>
    </Menu>
  );
}

/** 移除后占在原位的一行：8 秒内可以撤销。 */
export function UndoRow({ model, onUndo, onDismiss }: { model: ConnectionModelView; onUndo: () => void; onDismiss: () => void }) {
  const chat = model.usedBy.includes("chat");
  const others = PURPOSES.filter((purpose) => purpose.id !== "chat" && model.usedBy.includes(purpose.id)).map((purpose) => `「${purpose.label}」`);
  const effect = chat ? "，「会话默认」需要重新选一个模型" : others.length > 0 ? `，${others.join("")}改为跟随会话默认` : "";
  return (
    <div role="status" className="flex min-h-9 items-center gap-2 py-1 text-act-xs text-text-muted">
      <span className="min-w-0 flex-1">已移除 <b className="font-medium text-text-main">{model.effective.label}</b>{effect}。</span>
      <Button size="xs" onClick={onUndo}>撤销</Button>
      <IconButton label="关闭" tooltip={false} onClick={onDismiss}><X size={14} aria-hidden="true" /></IconButton>
    </div>
  );
}
