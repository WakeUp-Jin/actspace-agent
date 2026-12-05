import { useState } from "react";
import type { ChannelView } from "@actspace/shared";
import { deleteChannel } from "../../../api/subscriptions";
import { describeFailure } from "../../../hooks/use-async-load";
import { Button } from "../../ui/Button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "../../ui/Dialog";

/** 断开确认（V1-07 第 7.2 节）：删掉渠道、凭据和它的全部托管订阅，不能撤销，所以要确认。失败的原因红字写在框里。 */
export function DisconnectChannelDialog({ channel, sourceName, onClose, onDisconnected }: {
  channel: ChannelView;
  sourceName: string;
  onClose: () => void;
  onDisconnected: () => void;
}) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const confirm = async () => {
    setPending(true);
    setError(null);
    try {
      await deleteChannel(channel.id);
      onDisconnected();
    } catch (failure) {
      setError(describeFailure(failure, "断开失败，请稍后重试。"));
      setPending(false);
    }
  };
  return (
    <Dialog open onOpenChange={(open) => { if (!open && !pending) onClose(); }}>
      <DialogContent role="alertdialog" size="md" withDescription closeOnOutsideClick={false} className="p-5">
        <DialogTitle className="text-act-lg font-semibold text-text-main">{`断开${sourceName}`}</DialogTitle>
        <DialogDescription className="mt-2 text-act-xs leading-relaxed text-text-muted">
          {`「${channel.name}」的凭据会删掉，各个 Space 都不再收到它的消息。之前收到的消息还在。`}
        </DialogDescription>
        {error ? <p role="alert" className="mt-3 text-act-xs text-on-danger">{error}</p> : null}
        <DialogFooter className="mt-6">
          <Button variant="secondary" size="md" autoFocus onClick={onClose} disabled={pending}>取消</Button>
          <Button variant="danger-solid" size="md" onClick={() => void confirm()} busy={pending} disabled={pending}>断开</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
