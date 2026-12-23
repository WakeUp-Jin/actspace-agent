import { useCallback, useEffect, useRef, useState } from "react";
import type { ComputerUseSystemPermission, ComputerUseSystemPermissions } from "@actspace/shared";
import { computerUseApi } from "../../api/computer-use";
import { SettingGroup, SettingRow } from "../settings/SettingsPrimitives";
import { Button } from "../ui/Button";

const PERMISSIONS = [
  { key: "accessibility", title: "辅助功能", pane: "辅助功能", description: "向目标窗口发送点击、滚动和键盘输入。" },
  { key: "screenRecording", title: "屏幕录制", pane: "屏幕与系统音频录制", description: "截取目标窗口的画面，发送给当前模型服务。" },
] as const;

export function ComputerUsePermissions() {
  const [permissions, setPermissions] = useState<ComputerUseSystemPermissions | null>(null);
  const [requesting, setRequesting] = useState<ComputerUseSystemPermission | null>(null);
  const [lastRequest, setLastRequest] = useState<ComputerUseSystemPermission | null>(null);
  const [error, setError] = useState<string | null>(null);
  const sequence = useRef(0);

  // A focus check after leaving System Settings supersedes a late response from opening it.
  const refresh = useCallback(async (request?: ComputerUseSystemPermission) => {
    const id = ++sequence.current;
    if (request) {
      setRequesting(request);
      setLastRequest(request);
    }
    setError(null);
    try {
      const next = await computerUseApi.permissions(request ? { request } : {});
      if (id === sequence.current) {
        setPermissions(next);
        setLastRequest(key => key && next[key] ? null : key);
      }
    } catch {
      if (id === sequence.current) {
        if (!request) setPermissions(null);
        setError(request ? "请求系统权限失败，请重试。" : "读取系统权限失败。");
      }
    } finally {
      if (request) setRequesting(null);
    }
  }, []);
  useEffect(() => {
    const check = () => void refresh();
    check();
    window.addEventListener("focus", check);
    return () => {
      sequence.current++;
      window.removeEventListener("focus", check);
    };
  }, [refresh]);

  return (
    <div className="mx-3.5 mb-3">
      <SettingGroup title="macOS 系统权限" headingLevel={3}>
        {!permissions && !error ? <p role="status" className="px-4 py-3 text-act-xs text-text-muted">正在读取系统权限…</p> : null}
        {permissions ? PERMISSIONS.map(({ key, title, pane, description }) => (
          <SettingRow
            key={key}
            title={title}
            description={lastRequest === key && !requesting && !permissions[key] ?
              <span role="status">请在系统设置 › 隐私与安全性 › {pane} 中允许访问。如系统提示重启，请重启后再检查。</span> : description}
            control={permissions[key] ? <span className="text-act-xs text-operational">已允许</span> : (
              <Button shape="pill" aria-label={`为${title}去授权`} disabled={!!requesting} busy={requesting === key}
                onClick={() => void refresh(key)}>去授权</Button>
            )}
          />
        )) : null}
        {error ? (
          <div role="alert" className="flex items-center justify-between gap-2 px-4 py-2 text-act-xs text-on-danger">
            {error}
            <Button size="xs" disabled={!!requesting} onClick={() => void refresh()}>重试</Button>
          </div>
        ) : null}
      </SettingGroup>
    </div>
  );
}
