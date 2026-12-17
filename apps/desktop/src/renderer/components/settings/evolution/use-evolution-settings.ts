import { useCallback, useEffect, useRef, useState } from "react";
import type { EvaluationEnvironmentStatus, HarnessEvolutionSettings, HarnessEvolutionSettingsPatch } from "@actspace/shared";
import { eventsApi } from "../../../api/events";
import { harnessEvolutionApi } from "../../../api/harness-evolution";
import { friendlyError } from "../../harness-evolution/evolution-model";
import { useSettingsSaveNotice } from "../SettingsPrimitives";

/** 组件正在安装时，隔这么久重新看一次状态（Host 请求最长 30 秒，安装在后台跑）。 */
export const INSTALL_POLL_MS = 3000;

function installing(status: EvaluationEnvironmentStatus | null): boolean {
  return status?.modal.component === "installing" || status?.daytona.component === "installing";
}

/** 设置 › 自进化 这一页的数据：自进化设置和评估环境状态。 */
export function useEvolutionSettings() {
  const notifySaved = useSettingsSaveNotice();
  const [settings, setSettings] = useState<HarnessEvolutionSettings | null>(null);
  const [status, setStatus] = useState<EvaluationEnvironmentStatus | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);

  const load = useCallback(() => {
    setLoadError(null);
    void Promise.all([harnessEvolutionApi.getSettings(), harnessEvolutionApi.checkEnvironment()]).then(
      ([nextSettings, nextStatus]) => {
        if (!alive.current) return;
        setSettings(nextSettings);
        setStatus(nextStatus);
      },
      (error: unknown) => { if (alive.current) setLoadError(friendlyError(error, "读取设置失败。")); },
    );
  }, []);
  useEffect(() => { load(); }, [load]);

  const reloadSettings = useCallback(async () => {
    try {
      const next = await harnessEvolutionApi.getSettings();
      if (alive.current) setSettings(next);
    } catch (error) {
      if (alive.current) setSaveError(friendlyError(error, "读取设置失败。"));
    }
  }, []);
  useEffect(() => eventsApi.harnessEvolutionChanged((change) => { if (change.kind === "settings") void reloadSettings(); }), [reloadSettings]);

  const update = useCallback(async (patch: HarnessEvolutionSettingsPatch): Promise<boolean> => {
    setSaveError(null);
    try {
      const next = await harnessEvolutionApi.setSettings(patch);
      if (!alive.current) return true;
      setSettings(next);
      notifySaved();
      return true;
    } catch (error) {
      if (alive.current) setSaveError(friendlyError(error, "保存失败，请重试。"));
      return false;
    }
  }, [notifySaved]);

  const refreshStatus = useCallback(async () => {
    try {
      const next = await harnessEvolutionApi.checkEnvironment();
      if (alive.current) setStatus(next);
    } catch (error) {
      if (alive.current) setSaveError(friendlyError(error, "检查评估环境失败。"));
    }
  }, []);

  // 某一家在装组件：每 3 秒看一次，不再是 installing 就停；页面卸载时一起停。
  const isInstalling = installing(status);
  useEffect(() => {
    if (!isInstalling) return undefined;
    const timer = window.setInterval(() => { void refreshStatus(); }, INSTALL_POLL_MS);
    return () => window.clearInterval(timer);
  }, [isInstalling, refreshStatus]);

  return { settings, status, loadError, saveError, load, update, refreshStatus, reloadSettings, applyStatus: setStatus };
}

export type EvolutionSettingsState = ReturnType<typeof useEvolutionSettings>;
