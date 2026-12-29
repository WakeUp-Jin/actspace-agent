import { useCallback, useEffect, useRef, useState } from "react";
import type { ComputerUseSystemPermission, DesktopComputerUsePermissions } from "@actspace/shared";
import { computerUseApi } from "../../api/computer-use";
import { SettingGroup, SettingRow } from "../settings/SettingsPrimitives";
import { Button } from "../ui/Button";
import { ConfirmDialog } from "../ui/ConfirmDialog";

const PERMISSIONS = [
  { key: "accessibility", title: "辅助功能", pane: "辅助功能", description: "向目标窗口发送点击、滚动和键盘输入。" },
  { key: "screenRecording", title: "屏幕录制", pane: "屏幕与系统音频录制", description: "截取目标窗口的画面，发送给当前模型服务。" },
] as const;

export function ComputerUsePermissions() {
  const [permissions, setPermissions] = useState<DesktopComputerUsePermissions | null>(null);
  const [requesting, setRequesting] = useState<ComputerUseSystemPermission | null>(null);
  const [lastRequest, setLastRequest] = useState<ComputerUseSystemPermission | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<ComputerUseSystemPermission[]>([]);
  const [awaitingGrant, setAwaitingGrant] = useState<ComputerUseSystemPermission[]>([]);
  const sequence = useRef(0);
  const mounted = useRef(false);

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
        setAwaitingGrant(keys => keys.filter(key => !next[key]));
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
    mounted.current = true;
    const check = () => void refresh();
    check();
    window.addEventListener("focus", check);
    return () => {
      mounted.current = false;
      sequence.current++;
      window.removeEventListener("focus", check);
    };
  }, [refresh]);

  const missing = PERMISSIONS.filter(({ key }) => permissions && !permissions[key] && !awaitingGrant.includes(key));
  const names = (keys: ComputerUseSystemPermission[]) =>
    PERMISSIONS.filter(({ key }) => keys.includes(key)).map(({ title }) => title).join("、");
  const reset = async () => {
    try {
      const result = await computerUseApi.resetSystemPermissions(confirming.length === 2 ? "both" : confirming[0]);
      if (!mounted.current) return;
      setAwaitingGrant(keys => [...keys, ...result.reset]);
      if (result.failed.length) {
        setConfirming(result.failed);
        await refresh();
        return (result.reset.length ? names(result.reset) + "已重置。" : "") +
          names(result.failed) + "重置失败，请重试或在系统设置中移除 ActSpace 后重新添加。";
      }
      setConfirming([]);
      // Request one permission per user action. macOS may switch apps or restart us.
      await refresh(result.reset[0]);
    } catch {
      return "无法重置系统权限。请重新打开 ActSpace 后重试。";
    }
  };

  return (
    <div className="-mb-px pt-3">
      <SettingGroup title="macOS 系统权限" headingLevel={3}>
        {!permissions && !error ? <p role="status" className="py-3 text-act-xs text-text-muted">正在读取系统权限…</p> : null}
        {permissions ? PERMISSIONS.map(({ key, title, pane, description }) => (
          <SettingRow
            key={key}
            title={title}
            description={lastRequest === key && !requesting && !permissions[key] ?
              <span role="status">请在系统设置 › 隐私与安全性 › {pane} 中允许访问。列表里没有 ActSpace 时，从引导窗把应用拖入列表。如系统提示重启，请重启后再检查。</span> : description}
            control={permissions[key] ? <span className="text-act-xs text-operational">已允许</span> : (
              <Button aria-label={`为${title}去授权`} disabled={!!requesting} busy={requesting === key}
                onClick={() => void refresh(key)}>去授权</Button>
            )}
          />
        )) : null}
        {permissions?.recovery && missing.length ? (
          <SettingRow
            title={permissions.recovery === "changed" ? "更新后需重新授权" : "系统开关已打开却无法使用？"}
            description={permissions.recovery === "changed"
              ? "ActSpace 的临时签名已变化。请重置失效的权限，再到系统设置中允许访问。"
              : "更新后，macOS 可能仍保留旧版 ActSpace 的授权。首次使用请直接点「去授权」。"}
            control={<Button variant="danger" disabled={!!requesting}
              onClick={() => setConfirming(missing.map(({ key }) => key))}>重置并授权</Button>}
          />
        ) : null}
        {awaitingGrant.length ? (
          <p role="status" className="py-3 text-act-xs text-text-muted">
            {names(awaitingGrant)}已重置，请逐项允许访问。若系统仍显示旧开关，请移除 ActSpace 后重新添加。
          </p>
        ) : null}
        {error ? (
          <div role="alert" className="flex items-center justify-between gap-2 py-2 text-act-xs text-on-danger">
            {error}
            <Button size="xs" disabled={!!requesting} onClick={() => void refresh()}>重试</Button>
          </div>
        ) : null}
      </SettingGroup>
      {confirming.length ? (
        <ConfirmDialog
          title="重置 ActSpace 的系统权限？"
          description={`仅重置尚未生效的${names(confirming)}权限。重置后会申请${names(confirming.slice(0, 1))}权限。${confirming.length === 2 ? "屏幕录制请再点「去授权」。" : ""}其他应用和会话数据不受影响。`}
          confirmLabel="重置并授权"
          pendingLabel="正在重置…"
          onConfirm={reset}
          onCancel={() => setConfirming([])}
        />
      ) : null}
    </div>
  );
}
