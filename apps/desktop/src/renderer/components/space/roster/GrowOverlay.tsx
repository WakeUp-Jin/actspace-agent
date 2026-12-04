import { useEffect } from "react";
import { Dialog, DialogContent, DialogTitle } from "../../ui/Dialog";
import { agentImage } from "../avatar/AgentAvatar";

/** 「长出」动画的总时长（界面规范第 18 节：2.3 秒）。 */
export const GROW_DURATION_MS = 2300;
const SPARK_COUNT = 10;

/**
 * 全屏半透明遮罩，头像变形、火花聚拢、新头像弹出，字幕「{名} 长成了名册里的一员」。
 * 2.3 秒后自己结束，Esc 可提前关；用户开了减少动态时不播动效，只显示字幕后同样结束（样式在 space.css）。
 */
export function GrowOverlay({ agentId, name, avatar, onDone }: { agentId: string; name: string; avatar: number | null; onDone: () => void }) {
  useEffect(() => {
    const timer = window.setTimeout(onDone, GROW_DURATION_MS);
    return () => window.clearTimeout(timer);
  }, [onDone]);

  const image = agentImage(agentId, avatar);
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onDone(); }}>
      <DialogContent size="sm" backdrop="overlay" closeOnOutsideClick={false} className="flex flex-col items-center gap-5 border-0 bg-transparent p-0 shadow-none">
        <div className="space-grow space-growing relative h-20 w-20" aria-hidden="true">
          <img className="space-grow-from absolute inset-0 h-full w-full rounded-act-pill object-cover" src={image} alt="" draggable={false} />
          {Array.from({ length: SPARK_COUNT }, (_, index) => {
            const angle = (index / SPARK_COUNT) * Math.PI * 2;
            return <i key={index} className="space-spark" style={{ ["--i" as string]: index, ["--x" as string]: `${(Math.cos(angle) * 74).toFixed(0)}px`, ["--y" as string]: `${(Math.sin(angle) * 74).toFixed(0)}px` }} />;
          })}
          <img className="space-grow-to absolute inset-0 h-full w-full rounded-act-xl object-cover" src={image} alt="" draggable={false} />
        </div>
        <DialogTitle className="m-0 text-act-md font-semibold text-text-main">{`${name} 长成了名册里的一员`}</DialogTitle>
      </DialogContent>
    </Dialog>
  );
}
