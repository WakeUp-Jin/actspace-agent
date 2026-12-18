import { useState } from "react";
import { Trash } from "lucide-react";
import { EVOLUTION_TRIALS_RANGE, type HarnessEvolutionSettings, type HarnessEvolutionSettingsPatch } from "@actspace/shared";
import { Button } from "../../ui/Button";
import { IconButton } from "../../ui/IconButton";
import { SettingGroup, SettingRow, SettingSubhead, SettingsInput, Stepper } from "../SettingsPrimitives";
import { datasetLabel, parseDataset } from "./evolution-settings-model";

/** 「评估」这一组：每道题做几次、数据集。每一项改了就保存。 */
export function DatasetGroup({
  evaluation,
  onUpdate,
}: {
  evaluation: HarnessEvolutionSettings["evaluation"];
  onUpdate: (patch: HarnessEvolutionSettingsPatch) => Promise<boolean>;
}) {
  const [draft, setDraft] = useState("");

  const add = () => {
    if (!draft.trim()) return;
    const source = parseDataset(draft);
    if (evaluation.datasets.some((item) => datasetLabel(item) === datasetLabel(source))) { setDraft(""); return; }
    void onUpdate({ evaluation: { datasets: [...evaluation.datasets, source] } }).then((saved) => { if (saved) setDraft(""); });
  };

  return (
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
      <SettingSubhead>数据集</SettingSubhead>
      <SettingRow tight title="每个 Agent 自己的题" control={<span className="text-act-xs text-text-faint">始终包含</span>} />
      {evaluation.datasets.map((source) => {
        const label = datasetLabel(source);
        return (
          <SettingRow
            key={label}
            tight
            title={<span className="min-w-0 truncate font-mono font-normal" title={label}>{label}</span>}
            control={
              <IconButton
                label={`移除数据集 ${label}`}
                tooltip="移除"
                variant="danger"
                onClick={() => void onUpdate({ evaluation: { datasets: evaluation.datasets.filter((item) => datasetLabel(item) !== label) } })}
              >
                <Trash size={14} aria-hidden="true" />
              </IconButton>
            }
          />
        );
      })}
      <SettingRow
        title="添加数据集"
        control={
          <>
            <SettingsInput
              aria-label="数据集名字或本机目录"
              placeholder="名字或本机目录"
              autoComplete="off"
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={(event) => { if (event.key === "Enter" && !event.nativeEvent.isComposing) { event.preventDefault(); add(); } }}
            />
            <Button variant="secondary" disabled={!draft.trim()} onClick={add}>添加</Button>
          </>
        }
      />
    </SettingGroup>
  );
}
