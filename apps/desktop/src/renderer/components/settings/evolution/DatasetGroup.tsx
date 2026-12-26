import { useState } from "react";
import { Plus, Trash } from "lucide-react";
import { EVOLUTION_TRIALS_RANGE, type HarnessEvolutionSettings, type HarnessEvolutionSettingsPatch } from "@actspace/shared";
import { Button } from "../../ui/Button";
import { IconButton } from "../../ui/IconButton";
import { PlainButton } from "../../ui/PlainButton";
import { SettingGroup, SettingRow, SettingsInput, Stepper } from "../SettingsPrimitives";
import { datasetLabel, parseDataset } from "./evolution-settings-model";

/** 「评估」和「数据集」两组：每道题做几次、数据集。每一项改了就保存。 */
export function DatasetGroup({
  evaluation,
  onUpdate,
}: {
  evaluation: HarnessEvolutionSettings["evaluation"];
  onUpdate: (patch: HarnessEvolutionSettingsPatch) => Promise<boolean>;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const text = draft?.trim() ?? "";

  const add = () => {
    if (!text) return;
    const source = parseDataset(text);
    if (evaluation.datasets.some((item) => datasetLabel(item) === datasetLabel(source))) { setDraft(null); return; }
    void onUpdate({ evaluation: { datasets: [...evaluation.datasets, source] } }).then((saved) => { if (saved) setDraft(null); });
  };

  return (
    <>
      <SettingGroup title="评估" headingLevel={3}>
        <SettingRow
          title="每道题做几次"
          control={
            <Stepper
              ariaLabel="每道题做几次"
              value={evaluation.trialsPerTask}
              min={EVOLUTION_TRIALS_RANGE.min}
              max={EVOLUTION_TRIALS_RANGE.max}
              onChange={(trialsPerTask) => void onUpdate({ evaluation: { trialsPerTask } })}
            />
          }
        />
      </SettingGroup>

      <SettingGroup title="数据集" headingLevel={3}>
        <SettingRow tight title="每个 Agent 自己的题" control={<span className="text-act-xs text-text-faint">始终包含</span>} />
        {evaluation.datasets.map((source) => {
          const label = datasetLabel(source);
          return (
            <SettingRow
              key={label}
              tight
              title={<span className="min-w-0 truncate font-mono text-act-xs" title={label}>{label}</span>}
              control={
                <IconButton
                  label={`移除数据集 ${label}`}
                  tooltip="移除"
                  variant="danger"
                  className="-mr-1.5"
                  onClick={() => void onUpdate({ evaluation: { datasets: evaluation.datasets.filter((item) => datasetLabel(item) !== label) } })}
                >
                  <Trash size={14} aria-hidden="true" />
                </IconButton>
              }
            />
          );
        })}
        {draft === null ? (
          <PlainButton onClick={() => setDraft("")} className="flex min-h-10 w-full items-center gap-2 text-act-xs text-text-faint transition-colors duration-(--motion-fast) hover:text-text-main">
            <Plus size={14} aria-hidden="true" />
            添加数据集
          </PlainButton>
        ) : (
          <div className="flex min-h-10 items-center gap-2 py-1.5">
            <SettingsInput
              autoFocus
              width="full"
              mono
              aria-label="数据集名字或本机目录"
              placeholder="名字或本机目录"
              autoComplete="off"
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.nativeEvent.isComposing) { event.preventDefault(); add(); }
                if (event.key === "Escape") { event.stopPropagation(); setDraft(null); }
              }}
            />
            <Button variant="secondary" disabled={!text} onClick={add}>添加</Button>
            <Button variant="ghost" className="-mr-2" onClick={() => setDraft(null)}>取消</Button>
          </div>
        )}
      </SettingGroup>
    </>
  );
}
