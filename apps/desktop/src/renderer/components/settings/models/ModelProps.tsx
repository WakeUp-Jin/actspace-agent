import { useEffect, useState } from "react";
import { THINKING_LEVELS, type EffectiveModel, type ModelOverrides, type ModelRates, type ThinkingLevel } from "@actspace/shared";
import { Select } from "../../ui/Select";
import { Switch } from "../../ui/Switch";
import { SettingsInput } from "../SettingsPrimitives";
import { CommitInput, Pill, Prop } from "./model-fields";
import {
  CONTEXT_PRESETS,
  LEVEL_LABELS,
  canRestore,
  canSeeImages,
  contextPreset,
  formatMultiplier,
  formatRateInput,
  formatTokenInput,
  levelName,
  parseRate,
  parseTokens,
  toggleLevel,
} from "./model-view";

export type FieldKey = "label" | "contextWindow" | "maxOutput" | "thinking" | "input" | "rates";
export type FieldsChange = <K extends keyof ModelOverrides>(field: K, value: ModelOverrides[K] | undefined) => void;

/**
 * 一个模型的全部属性，一行一项：上下文长度、显示名称、最大输出、思考、速度、图片输入、价格。
 * 每项改完就交给 onChange；值从 effective 读，保存后跟着新的有效值刷新。模型行展开和「添加模型 ID」共用。
 */
export function ModelProps({ effective, relay, apiModel, hideLabel = false, onChange }: {
  effective: EffectiveModel;
  relay: boolean;
  /** 模型自己的 id。显示名称就是它时不算「已修改」。 */
  apiModel?: string;
  hideLabel?: boolean;
  onChange: FieldsChange;
}) {
  const { thinking, speed } = effective;
  const restore = (field: FieldKey) => canRestore(effective, field) && !(field === "label" && effective.label === apiModel) ? () => onChange(field, undefined) : undefined;
  const scaled = effective.ratesScaled && effective.multiplier !== 1 ? `已 ×${formatMultiplier(effective.multiplier)}` : "";
  const images = canSeeImages(effective);

  return (
    <div className="flex flex-col">
      <Prop label="上下文长度" onRestore={restore("contextWindow")}>
        <ContextLength value={effective.contextWindow} onCommit={(value) => onChange("contextWindow", value ?? undefined)} />
      </Prop>
      {hideLabel ? null : (
        <Prop label="显示名称" onRestore={restore("label")}>
          <CommitInput quiet width="md" value={effective.label} aria-label="显示名称" onCommit={(text) => onChange("label", text.trim() || undefined)} />
        </Prop>
      )}
      <Prop label="最大输出" onRestore={restore("maxOutput")}>
        <CommitInput
          quiet
          width="sm"
          value={formatTokenInput(effective.maxOutput)}
          placeholder="未设置"
          aria-label="最大输出"
          onCommit={(text) => {
            const value = parseTokens(text);
            if (value === undefined) return false;
            onChange("maxOutput", value ?? undefined);
          }}
        />
      </Prop>
      <Prop label="思考档位">
        <span role="group" aria-label="思考档位" className="flex flex-wrap gap-0.5">
          {THINKING_LEVELS.map((level) => (
            <Pill key={level} role="checkbox" checked={Boolean(thinking?.levels.includes(level))} onClick={() => onChange("thinking", toggleLevel(thinking, level))}>{LEVEL_LABELS[level]}</Pill>
          ))}
        </span>
      </Prop>
      <Prop label="默认思考" onRestore={restore("thinking")}>
        <DefaultThinking effective={effective} onChange={(level) => thinking && onChange("thinking", { levels: thinking.levels, default: level })} />
      </Prop>
      {speed && (relay || speed.fast || speed.source === "user") ? (
        <Prop label="速度档位" onRestore={speed.source === "user" ? () => onChange("fast", undefined) : undefined}>
          <span role="group" aria-label="速度档位" className="flex flex-wrap gap-0.5">
            <Pill role="checkbox" checked disabled>默认</Pill>
            <Pill role="checkbox" checked={speed.fast} onClick={() => onChange("fast", !speed.fast)}>Fast</Pill>
          </span>
        </Prop>
      ) : null}
      {speed?.fast ? (
        <Prop label="默认速度">
          <Select
            variant="quiet"
            ariaLabel="默认速度"
            className="-ml-2"
            value={speed.default}
            options={[{ value: "default", label: "默认" }, { value: "fast", label: "Fast" }]}
            onValueChange={(value) => onChange("defaultSpeed", value === "fast" ? "fast" : undefined)}
          />
          <span className="text-act-xs text-text-faint">Fast 可能额外收费。是否加速和实际费用以服务商为准。</span>
        </Prop>
      ) : null}
      <Prop label="图片输入">
        <Switch ariaLabel="图片输入" checked={images} onChange={(next) => onChange("input", next ? ["text", "image"] : ["text"])} />
      </Prop>
      <Prop label="价格" note={<><span className="whitespace-nowrap">$ / 百万 token</span>{scaled ? <span className="block whitespace-nowrap max-[600px]:ml-1.5 max-[600px]:inline">{scaled}</span> : null}</>} top onRestore={restore("rates")}>
        <RateCells rates={effective.rates} onCommit={(rates) => onChange("rates", rates ?? undefined)} />
      </Prop>
    </div>
  );
}

/**
 * 上下文长度：常见的几档直接点，其余点「自定义」再填。
 * 当前值不在预设里时自动落在「自定义」上并显示输入框；还没有值时哪一档都不亮。
 */
function ContextLength({ value, onCommit }: { value: number | null; onCommit: (value: number | null) => void }) {
  const preset = contextPreset(value);
  const [custom, setCustom] = useState(value !== null && preset === null);
  // 点「自定义」才把焦点放进输入框；值本来就不在预设里时不抢焦点（「添加模型 ID」里用户还在输入 ID）。
  const [focus, setFocus] = useState(false);
  useEffect(() => setCustom(value !== null && preset === null), [value, preset]);
  return (
    <>
      <span role="group" aria-label="上下文长度" className="flex flex-wrap gap-0.5">
        {CONTEXT_PRESETS.map((item) => (
          <Pill
            key={item}
            checked={!custom && preset === item}
            onClick={() => {
              setCustom(false);
              if (preset !== item) onCommit(item);
            }}
          >
            {formatTokenInput(item)}
          </Pill>
        ))}
        <Pill checked={custom} onClick={() => { setCustom(true); setFocus(true); }}>自定义</Pill>
      </span>
      {custom ? (
        <CommitInput
          width="xs"
          className="tabular-nums"
          autoFocus={focus}
          value={formatTokenInput(value)}
          placeholder="256K"
          aria-label="自定义上下文长度"
          onCommit={(text) => {
            const next = parseTokens(text);
            if (next === undefined) return false;
            onCommit(next);
          }}
        />
      ) : null}
    </>
  );
}

function DefaultThinking({ effective, onChange }: { effective: EffectiveModel; onChange: (level: ThinkingLevel) => void }) {
  const levels = effective.thinking?.levels ?? null;
  if (!levels || levels.length === 0) {
    return <span className="text-act-sm text-text-faint">{levels ? "不支持思考" : "先选思考档位"}</span>;
  }
  return (
    <Select
      variant="quiet"
      value={effective.thinking?.default ?? ""}
      options={levels.map((level) => ({ value: level, label: levelName(levels, level) }))}
      onValueChange={(next) => onChange(next as ThinkingLevel)}
      ariaLabel="默认思考"
      className="-ml-2"
    />
  );
}

type RateField = "input" | "output" | "cacheRead" | "cacheWrite";
const RATE_CELLS: readonly { field: RateField; title: string; label: string }[] = [
  { field: "input", title: "输入", label: "输入价格" },
  { field: "output", title: "输出", label: "输出价格" },
  { field: "cacheRead", title: "缓存读", label: "缓存读价格" },
  { field: "cacheWrite", title: "缓存写", label: "缓存写价格" },
];

/**
 * 四格价格。输入 / 输出一起提交：两格都填了才保存，两格都清空就回到目录价；只填了一格时先留着，另一格标红。
 * 缓存读 / 写各自提交，没有输入输出价时不能填。显示的是已经乘过倍率的价格；手填的就是实际价格。
 */
function RateCells({ rates, onCommit }: { rates: ModelRates | null; onCommit: (rates: ModelRates | null) => void }) {
  const initialInput = formatRateInput(rates?.input);
  const initialOutput = formatRateInput(rates?.output);
  const initial = { input: initialInput, output: initialOutput };
  const [text, setText] = useState(initial);
  useEffect(() => setText({ input: initialInput, output: initialOutput }), [initialInput, initialOutput]);
  const commitPair = () => {
    if (text.input === initial.input && text.output === initial.output) return;
    const input = parseRate(text.input);
    const output = parseRate(text.output);
    if (input === undefined || output === undefined) return setText(initial);
    if (input === null && output === null) return onCommit(null);
    if (input === null || output === null) return;
    onCommit({ input, output, cacheRead: rates?.cacheRead ?? null, cacheWrite: rates?.cacheWrite ?? null });
  };
  const half = Boolean(text.input.trim()) !== Boolean(text.output.trim());
  return (
    <span className="grid grid-cols-[repeat(4,88px)] gap-x-2 gap-y-2 max-[600px]:w-full max-[600px]:grid-cols-2">
      {RATE_CELLS.map(({ field, title, label }) => (
        <span key={field} className="flex min-w-0 flex-col">
          <span aria-hidden="true" className="text-act-xxs text-text-subtle">{title}</span>
          {field === "input" || field === "output" ? (
            <SettingsInput
              quiet
              width="full"
              value={text[field]}
              placeholder="—"
              inputMode="decimal"
              aria-label={label}
              invalid={half && !text[field].trim()}
              className="tabular-nums"
              onChange={(event) => setText((current) => ({ ...current, [field]: event.target.value }))}
              onBlur={commitPair}
              onKeyDown={(event) => {
                if (event.key === "Enter") (event.target as HTMLInputElement).blur();
                if (event.key === "Escape") { event.stopPropagation(); setText(initial); }
              }}
            />
          ) : (
            <CommitInput
              quiet
              width="full"
              value={formatRateInput(rates?.[field])}
              placeholder="—"
              inputMode="decimal"
              disabled={!rates}
              aria-label={label}
              className="tabular-nums"
              onCommit={(value) => {
                const parsed = parseRate(value);
                if (parsed === undefined || !rates) return false;
                onCommit({ ...rates, [field]: parsed });
              }}
            />
          )}
        </span>
      ))}
    </span>
  );
}
