import { useState } from "react";
import { appApi } from "../../api/app";
import { useBusySessionCount } from "../../session/live-runs/live-runs-context";
import { Button } from "../ui/Button";
import { ConfirmDialog } from "../ui/ConfirmDialog";
import { restartConfirmText } from "./plugin-bundles-model";

/**
 * 「立即重启」：没有运行中的会话就直接重启；有的话先确认，说清会停止几个。
 * 重启的是本机服务（`host.restart`），窗口不关；主进程等服务重新起来后自动重连。
 */
export function RestartAppButton({ size = "xs" }: { size?: "xs" | "sm" }) {
  const running = useBusySessionCount();
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const restart = async (): Promise<string | null> => {
    try {
      await appApi.relaunch();
      return null;
    } catch {
      return "重启失败，请重试。";
    }
  };
  return (
    <>
      <Button
        size={size}
        onClick={() => {
          if (running > 0) { setConfirming(true); return; }
          setError(null);
          void restart().then(setError);
        }}
      >
        立即重启
      </Button>
      {error ? <span role="alert" className="text-act-xs text-on-danger">{error}</span> : null}
      {confirming ? (
        <ConfirmDialog
          title="立即重启？"
          description={restartConfirmText(running)}
          confirmLabel="重启"
          pendingLabel="正在重启…"
          onCancel={() => setConfirming(false)}
          onConfirm={restart}
        />
      ) : null}
    </>
  );
}
