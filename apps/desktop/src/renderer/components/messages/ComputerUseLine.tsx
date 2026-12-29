import { isComputerUsePauseReason, type ComputerUseActionName, type ComputerUseToolPreview, type MessageBlock } from "@actspace/shared";
import { useContext, useEffect, useState } from "react";
import { sessionsApi } from "../../api/sessions";
import { ActiveSessionContext } from "../../session/active-session-context";
import { computerUseReasons } from "../computer-use-reasons";
import { Button } from "../ui/Button";
import { Dialog, DialogClose, DialogContent, DialogTitle, DialogTrigger } from "../ui/Dialog";
import { PlainButton } from "../ui/PlainButton";
import { ComputerUseApproval } from "./ComputerUseApproval";
import { getToolLogLineClass, getToolLogLineTextProps } from "./ToolLogLine";
import { ToolLogShimmer } from "./ToolLogShimmer";

const ACTIONS: Record<ComputerUseActionName, string> = {
  screenshot: "观察窗口", wait: "等待并观察", click: "点击", move: "移动指针", scroll: "滚动", drag: "拖动",
  type: "输入文字", key: "按键", guide: "指引位置", preview: "预演操作",
  say: "显示气泡", answer: "展示回答", draw: "标注位置", list_frames: "列出历史截图", recall_frame: "回看截图",
};

type Frame = NonNullable<ComputerUseToolPreview["frame"]>;
export type ComputerUseBlock = Extract<MessageBlock, { kind: "tool" }>;
const clock = new Intl.DateTimeFormat("zh-CN", { hourCycle: "h23", hour: "2-digit", minute: "2-digit", second: "2-digit" });
const timestamp = new Intl.DateTimeFormat("zh-CN", { dateStyle: "medium", timeStyle: "medium", hourCycle: "h23" });

function StoredFrame({ sessionId, frame, title }: { sessionId: string; frame: Frame; title: string }) {
  const [src, setSrc] = useState<string | null>();
  useEffect(() => {
    let ignore = false;
    // Only an explicit preview reads pixels. A missing or corrupt image must never trigger a new capture.
    void sessionsApi.readArtifact({ sessionId, artifactPath: frame.artifactId }).then(({ dataUrl, error }) => {
      if (!ignore) setSrc(!error && dataUrl && /^data:image\/(?:png|jpeg|webp);base64,/.test(dataUrl) ? dataUrl : null);
    }, () => { if (!ignore) setSrc(null); });
    return () => { ignore = true; };
  }, [sessionId, frame.artifactId]);
  if (src === undefined) return <p role="status" className="text-act-sm text-text-muted">读取截图中…</p>;
  if (!src) return <p role="alert" className="text-act-sm text-on-danger">{computerUseReasons.frame_unavailable}</p>;
  return <img alt={title} className="max-h-[65vh] w-full object-contain" src={src} onError={() => setSrc(null)} />;
}

function Preview({ frame }: { frame: Frame }) {
  const sessionId = useContext(ActiveSessionContext)?.sessionId;
  const captured = new Date(frame.capturedAt);
  const compact = frame.frameId.length > 8;
  // The suffix disambiguates captures within one second. Only the original artifact ID selects the image.
  const label = compact ? `· ${clock.format(captured)} #${frame.frameId.slice(-6)}` : frame.frameId;
  const title = `历史截图 ${label}`;
  const caption = frame.historical ? title : `截图 ${label}`;
  if (!sessionId) return <span className="truncate">{caption}</span>;
  const action = `查看截图 ${label}${compact && frame.historical ? "（历史）" : ""}`;
  return (
    <Dialog>
      <DialogTrigger asChild>
        <PlainButton aria-label={action} className="min-w-0 truncate tabular-nums text-text-muted hover:underline">
          {compact ? action : caption}
        </PlainButton>
      </DialogTrigger>
      <DialogContent size="xl" backdrop="overlay" className="flex max-h-[86vh] flex-col gap-3 overflow-y-auto p-4">
        <div className="flex min-w-0 items-center justify-between gap-3">
          <DialogTitle className="min-w-0 truncate text-act-lg font-semibold text-text-main">{title}</DialogTitle>
          <DialogClose asChild><Button size="sm">关闭</Button></DialogClose>
        </div>
        <StoredFrame key={`${sessionId}:${frame.artifactId}`} sessionId={sessionId} frame={frame} title={title} />
        <div className="flex min-w-0 flex-wrap justify-between gap-2 text-act-xs tabular-nums text-text-muted">
          <span><time dateTime={frame.capturedAt}>{timestamp.format(captured)}</time> · {frame.width} × {frame.height}</span>
          {compact ? (
            <details className="min-w-0">
              <summary className="w-fit cursor-pointer focus-visible:outline-2 focus-visible:outline-focus-ring">截图编号</summary>
              <code className="select-all break-all">{frame.frameId}</code>
            </details>
          ) : null}
        </div>
      </DialogContent>
    </Dialog>
  );
}

export default function ComputerUseLine({ message, className }: { message: ComputerUseBlock; className?: string }) {
  const preview = message.computerUse;
  const action = preview ? ACTIONS[preview.action] : "操控电脑";
  const { status } = message;
  if (status === "pending") return <ComputerUseApproval requestId={message.approvalRequestId} className={className} />;
  if (status === "running") return (
    <div className={getToolLogLineClass(status, className)}>
      <span {...getToolLogLineTextProps(status, action)}>{action}<ToolLogShimmer text={action} /></span>
    </div>
  );
  const code = preview?.code;
  const paused = isComputerUsePauseReason(code);
  const failed = status === "failed" || message.isError || !!code;
  const unknown = status === "outcome-unknown" || preview?.delivery === "unknown";
  const outcome = status === "denied" ? "已拒绝"
    : unknown ? "投递结果未知，请先核对窗口"
    : failed && preview?.delivery === "sent" ? "已发送，未能确认结果"
    : paused ? "已暂停" : status === "aborted" || code === "cancelled" ? "已取消" : failed ? "失败" : null;
  const reason = code && code !== "cancelled" && !unknown ? computerUseReasons[code] : null;
  return (
    <div className={getToolLogLineClass(undefined, className)}>
      <span className="shrink-0">{action}</span>
      {outcome ? <span className={paused ? "text-on-warning" : "text-on-danger"}>{outcome}{reason ? ` · ${reason}` : ""}</span> : null}
      {!outcome && preview?.frame ? <Preview key={preview.frame.artifactId} frame={preview.frame} /> : null}
    </div>
  );
}
