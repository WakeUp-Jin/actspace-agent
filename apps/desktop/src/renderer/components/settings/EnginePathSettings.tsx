import { useEffect, useState } from "react";
import type { AgentEngine } from "@actspace/shared";
import { enginePathsApi, type EnginePathState } from "../../api/engines";
import { invalidateEngine } from "../space/model/use-engine";
import { Button } from "../ui/Button";
import { SettingGroup, SettingRow, SettingTag, useSettingsSaveNotice } from "./SettingsPrimitives";

function EnginePathRow({ engine, label }: { engine: AgentEngine; label: string }) {
  const [state, setState] = useState<EnginePathState>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const notify = useSettingsSaveNotice();

  useEffect(() => {
    let active = true;
    setBusy(true);
    setError(undefined);
    void enginePathsApi.getPath(engine)
      .then(value => {
        if (!active) return;
        setState(value);
        if (attempt > 0) invalidateEngine(engine);
      })
      .catch(() => { if (active) setError("读取路径失败。"); })
      .finally(() => { if (active) setBusy(false); });
    return () => { active = false; };
  }, [engine, attempt]);

  async function change(reset: boolean) {
    setBusy(true);
    setError(undefined);
    try {
      const result = reset ? { state: await enginePathsApi.resetPath(engine) } : await enginePathsApi.selectPath(engine);
      if ("canceled" in result) return;
      if ("error" in result) {
        setError(result.error);
        return;
      }
      setState(result.state);
      invalidateEngine(engine);
      notify();
    } catch {
      setError("更新路径失败，请重试。");
    } finally {
      setBusy(false);
    }
  }

  const message = error ?? state?.reason;
  return <SettingRow
    title={<>{label}{state && <SettingTag>{state.custom ? "自定义" : "自动查找"}</SettingTag>}</>}
    description={<>
      {state?.path && <div className="break-all font-mono select-text" title={state.path}>{state.path}</div>}
      {busy && <div role="status">正在检查…</div>}
      {!busy && message && <div role="alert" className="text-on-danger">{message}</div>}
    </>}
    control={<>
      {message && <Button variant="ghost" disabled={busy} aria-label={`重新检测 ${label}`} onClick={() => setAttempt(n => n + 1)}>重新检测</Button>}
      {state?.custom && <Button variant="ghost" disabled={busy} aria-label={`${label} 恢复自动查找`} onClick={() => void change(true)}>恢复自动查找</Button>}
      <Button disabled={busy} aria-label={`选择文件，${label}`} onClick={() => void change(false)}>选择文件</Button>
    </>}
  />;
}

export function EnginePathSettings() {
  return <SettingGroup title="外部引擎" headingLevel={3} description="选择后会运行文件检查版本，请只选择可信的程序。">
    <EnginePathRow engine="claude-code" label="Claude Code" />
    <EnginePathRow engine="codex" label="Codex" />
  </SettingGroup>;
}
