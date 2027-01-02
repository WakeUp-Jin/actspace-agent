import { useCallback, useEffect, useRef, useState } from "react";
import type { ModelConnectionsResult, ModelConnectionsView } from "@actspace/shared";
import { eventsApi } from "../../../api/events";
import { modelConnectionsApi } from "../../../api/model-connections";
import { useSettingsSaveNotice } from "../SettingsPrimitives";

/**
 * 设置 › 模型的数据：读整份视图，所有修改走 `run`。
 * 修改成功换成返回的新视图并提示「已保存」（savedText 为 null 时不提示，由调用方就地显示）；失败把原因放进 error，由页面顶部显示。
 */
export function useModelConnections(onChanged?: () => void) {
  const [view, setView] = useState<ModelConnectionsView | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [readError, setReadError] = useState<string | null>(null);
  const setError = useCallback((message: string | null) => {
    setReadError(null);
    setSaveError(message);
  }, []);
  const notify = useSettingsSaveNotice();
  const changed = useRef(onChanged);
  changed.current = onChanged;

  const generation = useRef(0);
  // 写入的 settingsChanged 可能比写入响应先到。回读尚未完成时仍要接收已保存的视图，
  // 否则下一次写入会让这次回读也失效，部分失败后重试就会重复提交已成功的操作。
  const applied = useRef(0);
  const reload = useCallback(async () => {
    const request = ++generation.current;
    try {
      const next = await modelConnectionsApi.list();
      if (request !== generation.current) return;
      applied.current = request;
      setView(next);
      // 后台刷新只能清除读取错误，不能替用户关掉保存失败提示。
      setReadError(null);
    } catch (cause) {
      if (request !== generation.current) return;
      setReadError(cause instanceof Error ? cause.message : "读取模型设置失败。");
    }
  }, []);

  useEffect(() => {
    const unsubscribe = eventsApi.settingsChanged(({ changedNamespaces }) => {
      if (changedNamespaces.includes("models")) void reload();
    });
    void reload();
    return () => {
      ++generation.current;
      unsubscribe();
    };
  }, [reload]);

  const run = useCallback(async (mutation: () => Promise<ModelConnectionsResult>, savedText?: string | null): Promise<ModelConnectionsResult> => {
    const request = ++generation.current;
    let result: ModelConnectionsResult;
    try {
      result = await mutation();
    } catch (cause) {
      result = { ok: false, error: { code: "write_failed", message: cause instanceof Error ? cause.message : "保存失败。" } };
    }
    // renderer 的 tsconfig 不是 strict，ok 字面量不收窄，用 "error" in 判断。
    if ("error" in result) {
      setError(result.error.message);
      return result;
    }
    if (request > applied.current) {
      applied.current = request;
      setView(result.view);
    }
    setError(null);
    if (savedText !== null) notify(savedText);
    changed.current?.();
    return result;
  }, [notify, setError]);

  return { view, error: saveError ?? readError, setError, reload, run };
}

export type ModelConnectionsController = ReturnType<typeof useModelConnections>;
