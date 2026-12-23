import { useEffect, useRef, useState } from "react";
import { LoaderCircle } from "lucide-react";
import type { EvaluationEnvironmentStatus } from "@actspace/shared";
import { harnessEvolutionApi } from "../../../api/harness-evolution";
import { friendlyError } from "../../harness-evolution/evolution-model";
import { Button } from "../../ui/Button";
import { cn } from "../../ui/cn";
import { SettingLinkRow, SettingRow, SettingsInput, useSettingsSaveNotice } from "../SettingsPrimitives";
import { harborRow, proxyProblem, type HarborRow } from "./evolution-settings-model";

const ACTION_LABEL: Record<NonNullable<HarborRow["action"]>, string> = { install: "安装", update: "更新", reinstall: "重新安装" };

/**
 * 「评估环境」最上面：Harbor 行（安装 / 更新 / 重新安装）和收起的「高级设置」（代理地址）。
 * 点按钮只是请求开始安装，进度看页面轮询到的 `status.harbor`；代理地址只放在这里的状态里，不保存。
 */
export function HarborGroup({
  status,
  onStatus,
}: {
  status: EvaluationEnvironmentStatus | null;
  onStatus: (status: EvaluationEnvironmentStatus) => void;
}) {
  const notify = useSettingsSaveNotice();
  const [advanced, setAdvanced] = useState(false);
  const [proxy, setProxy] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const [requesting, setRequesting] = useState(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);

  const row = harborRow(status?.harbor);
  const busy = row.busy || requesting;
  const error = problem ?? (row.error ? `安装失败：${row.error}` : null);

  const install = async () => {
    const found = proxyProblem(proxy);
    if (found) { setProblem(found); return; }
    setProblem(null);
    setRequesting(true);
    const proxyUrl = proxy.trim();
    try {
      const result = await harnessEvolutionApi.installHarbor(proxyUrl ? { proxyUrl } : {});
      if (!alive.current) return;
      if (result.ok) onStatus(result.status);
      else notify(result.message);
    } catch (failure) {
      if (alive.current) notify(friendlyError(failure, "评估服务不可用。"));
    } finally {
      if (alive.current) setRequesting(false);
    }
  };

  const control = busy ? (
    <span role="status" className="inline-flex items-center gap-1.5 text-act-xs text-text-muted">
      <LoaderCircle size={13} className="animate-spin" aria-hidden="true" />
      正在安装…
    </span>
  ) : row.action ? (
    <Button variant="secondary" onClick={() => void install()}>{ACTION_LABEL[row.action]}</Button>
  ) : (
    <span className={cn("text-act-xs", row.tone === "faint" ? "text-text-faint" : "text-text-muted")}>{row.text}</span>
  );

  return (
    <div className="divide-y divide-line/60 overflow-hidden rounded-act-group border border-line bg-surface">
      <div>
        <SettingRow title="Harbor" control={control} />
        {error ? <p role="alert" className="px-4 pb-2.5 text-act-xs leading-relaxed text-on-danger [overflow-wrap:anywhere]">{error}</p> : null}
      </div>
      <SettingLinkRow title="高级设置" expanded={advanced} controlsId="harbor-advanced" onClick={() => setAdvanced((open) => !open)} />
      {advanced ? (
        <div id="harbor-advanced">
          <SettingRow
            title="代理地址"
            control={
              <SettingsInput
                aria-label="代理地址"
                placeholder="http://127.0.0.1:7890"
                autoComplete="off"
                mono
                value={proxy}
                onChange={(event) => { setProxy(event.target.value); setProblem(null); }}
                onKeyDown={(event) => { if (event.key === "Enter" && !event.nativeEvent.isComposing) event.preventDefault(); }}
              />
            }
          />
        </div>
      ) : null}
    </div>
  );
}
