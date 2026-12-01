import { useCallback, useEffect, useState } from "react";
import { Trash } from "lucide-react";
import {
  EVOLUTION_TRIALS_RANGE,
  type EvaluationEnvironment,
  type EvolutionDatasetSource,
  type HarnessEvolutionSettings,
  type HarnessEvolutionSettingsPatch,
} from "@actspace/shared";
import { Button } from "../ui/Button";
import { IconButton } from "../ui/IconButton";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "../ui/Dialog";
import { SegmentedControl, SettingGroup, SettingRow, SettingsInput, Stepper, Toggle } from "../settings/SettingsPrimitives";
import { harnessEvolutionApi } from "../../api/harness-evolution";
import { friendlyError } from "./evolution-model";

const CHECK_LABEL = { docker: "Docker", python: "Python", harbor: "Harbor", "daytona-api-key": "Daytona API key" } as const;
const PLACE_OPTIONS = [{ value: "local", label: "本机" }, { value: "cloud", label: "云端" }] as const;

function datasetLabel(source: EvolutionDatasetSource): string {
  return source.kind === "registry" ? source.name : source.path;
}

/** 写成路径的当本机目录，其余当登记表里的名字。 */
function parseDataset(text: string): EvolutionDatasetSource {
  const value = text.trim();
  return /^([/~]|[A-Za-z]:[\\/])/.test(value) ? { kind: "directory", path: value } : { kind: "registry", name: value };
}

/** 运行设置：定时、评估位置、每道题做几次、数据集、评估环境（V2-03 §3.7）。每一项改了就保存。 */
export function EvolutionSettingsDialog({ onClose }: { onClose: () => void }) {
  const [settings, setSettings] = useState<HarnessEvolutionSettings | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [environment, setEnvironment] = useState<EvaluationEnvironment | null>(null);
  const [environmentError, setEnvironmentError] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const [confirmingCloud, setConfirmingCloud] = useState(false);
  const [time, setTime] = useState("");
  const [newDataset, setNewDataset] = useState("");

  const load = useCallback(() => {
    setLoadError(null);
    void harnessEvolutionApi.getSettings().then(
      (next) => { setSettings(next); setTime(next.schedule.time); },
      (error: unknown) => setLoadError(friendlyError(error, "读取运行设置失败。")),
    );
  }, []);
  const check = useCallback(() => {
    setChecking(true);
    setEnvironmentError(null);
    void harnessEvolutionApi.checkEnvironment().then(
      (next) => { setEnvironment(next); setChecking(false); },
      (error: unknown) => { setEnvironmentError(friendlyError(error, "检查评估环境失败。")); setChecking(false); },
    );
  }, []);
  useEffect(() => { load(); check(); }, [load, check]);

  const save = async (patch: HarnessEvolutionSettingsPatch): Promise<boolean> => {
    setSaveError(null);
    try {
      const next = await harnessEvolutionApi.setSettings(patch);
      setSettings(next);
      setTime(next.schedule.time);
      // 评估位置变了，要检查的东西（本机查 Docker，云端查 Daytona API key）也变了，马上重新检查。
      if (patch.evaluation?.place) check();
      return true;
    } catch (error) {
      setSaveError(friendlyError(error, "保存失败，请重试。"));
      return false;
    }
  };

  const choosePlace = (place: "local" | "cloud") => {
    if (!settings || settings.evaluation.place === place) return;
    if (place === "cloud" && !settings.evaluation.cloudConfirmed) { setConfirmingCloud(true); return; }
    setConfirmingCloud(false);
    void save({ evaluation: { place } });
  };
  const addDataset = () => {
    if (!settings || !newDataset.trim()) return;
    const source = parseDataset(newDataset);
    if (settings.evaluation.datasets.some((item) => datasetLabel(item) === datasetLabel(source))) { setNewDataset(""); return; }
    void save({ evaluation: { datasets: [...settings.evaluation.datasets, source] } }).then((saved) => { if (saved) setNewDataset(""); });
  };

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent size="lg" withDescription className="flex max-h-[min(720px,calc(100vh-48px))] flex-col p-5">
        <DialogTitle className="text-act-lg font-semibold text-text-main">运行设置</DialogTitle>
        <DialogDescription className="mt-1 text-act-xs leading-relaxed text-text-muted">Harness 工程师什么时候运行，以及怎么评估它提出的修改。</DialogDescription>
        <DialogBody className="mt-4 flex flex-col gap-5 pr-1">
          {loadError ? (
            <div role="alert" className="flex items-center gap-3 text-act-sm text-danger">
              <span>{loadError}</span>
              <Button variant="secondary" size="xs" onClick={load}>重试</Button>
            </div>
          ) : !settings ? (
            <p role="status" className="text-act-sm text-text-faint">正在读取…</p>
          ) : (
            <>
              <SettingGroup title="定时运行">
                <SettingRow
                  title="每天自动运行"
                  description="关闭后只在你点「立即运行」时运行。"
                  control={<Toggle ariaLabel="每天自动运行" checked={settings.schedule.enabled} onChange={(enabled) => void save({ schedule: { enabled } })} />}
                />
                <SettingRow
                  title="运行时间"
                  description="本机时间。"
                  disabled={!settings.schedule.enabled}
                  control={
                    <SettingsInput
                      type="time"
                      width="sm"
                      aria-label="运行时间"
                      disabled={!settings.schedule.enabled}
                      value={time}
                      onChange={(event) => {
                        setTime(event.target.value);
                        if (/^([01]\d|2[0-3]):[0-5]\d$/.test(event.target.value)) void save({ schedule: { time: event.target.value } });
                      }}
                    />
                  }
                />
              </SettingGroup>

              <SettingGroup title="评估">
                <SettingRow
                  title="评估位置"
                  description={confirmingCloud ? undefined : "本机用 Docker 跑；云端用 Daytona。"}
                  control={<SegmentedControl ariaLabel="评估位置" value={settings.evaluation.place} options={PLACE_OPTIONS} onChange={choosePlace} />}
                />
                {confirmingCloud ? (
                  <div role="alert" className="flex flex-col gap-2 px-4 py-3 text-act-xs leading-relaxed text-text-muted">
                    <span>切到云端评估时，模型的 key 会进入云端容器。确认以后才会切换。</span>
                    <span className="flex gap-2">
                      <Button variant="secondary" size="xs" onClick={() => { setConfirmingCloud(false); void save({ evaluation: { place: "cloud", cloudConfirmed: true } }); }}>确认并切换到云端</Button>
                      <Button variant="ghost" size="xs" onClick={() => setConfirmingCloud(false)}>取消</Button>
                    </span>
                  </div>
                ) : null}
                <SettingRow
                  title="每道题做几次"
                  description="多做几次，结果更稳，也更慢。"
                  control={
                    <Stepper
                      ariaLabel="每道题做几次"
                      value={settings.evaluation.trialsPerTask}
                      min={EVOLUTION_TRIALS_RANGE.min}
                      max={EVOLUTION_TRIALS_RANGE.max}
                      onChange={(trialsPerTask) => void save({ evaluation: { trialsPerTask } })}
                    />
                  }
                />
              </SettingGroup>

              <SettingGroup title="数据集" description="评估用的题。你自己建的题放在数据目录的 tasks 文件夹里，会一起带上。">
                {settings.evaluation.datasets.map((source) => (
                  <SettingRow
                    key={datasetLabel(source)}
                    title={datasetLabel(source)}
                    description={source.kind === "registry" ? "登记表里的数据集" : "本机目录"}
                    tight
                    control={
                      <IconButton
                        label={`移除数据集 ${datasetLabel(source)}`}
                        variant="danger"
                        onClick={() => void save({ evaluation: { datasets: settings.evaluation.datasets.filter((item) => datasetLabel(item) !== datasetLabel(source)) } })}
                      >
                        <Trash size={14} aria-hidden="true" />
                      </IconButton>
                    }
                  />
                ))}
                <SettingRow
                  title="添加数据集"
                  description="填登记表里的名字，或本机目录的路径。"
                  control={
                    <>
                      <SettingsInput
                        width="md"
                        aria-label="数据集名字或目录"
                        placeholder="例如 terminal-bench-sample@2.0"
                        value={newDataset}
                        onChange={(event) => setNewDataset(event.target.value)}
                        onKeyDown={(event) => { if (event.key === "Enter" && !event.nativeEvent.isComposing) { event.preventDefault(); addDataset(); } }}
                      />
                      <Button variant="secondary" disabled={!newDataset.trim()} onClick={addDataset}>添加</Button>
                    </>
                  }
                />
              </SettingGroup>

              <SettingGroup
                title="评估环境"
                action={<Button variant="ghost" busy={checking} disabled={checking} onClick={check}>重新检查</Button>}
              >
                {environmentError ? <p role="alert" className="px-4 py-3 text-act-xs text-danger">{environmentError}</p> : null}
                {environment?.checks.map((item) => (
                  <SettingRow
                    key={item.id}
                    title={CHECK_LABEL[item.id]}
                    description={item.detail}
                    tight
                    disabled={!item.required && !item.ok}
                    control={<span className={item.ok ? "text-act-xs text-success" : item.required ? "text-act-xs text-danger" : "text-act-xs text-text-faint"}>{item.ok ? "已就绪" : item.required ? "缺少" : "不需要"}</span>}
                  />
                ))}
              </SettingGroup>
            </>
          )}
        </DialogBody>
        {saveError ? <p role="alert" className="mt-3 text-act-xs text-danger">{saveError}</p> : null}
        <DialogFooter className="mt-5">
          <Button variant="secondary" size="md" onClick={onClose}>完成</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
