import { memo } from "react";
import { dividerText } from "../session/space-timeline";

/** 居中小字，两侧细线：「今天 09:12」「昨天 09:12」「12月3日 09:12」。 */
export const TimeDivider = memo(function TimeDivider({ at }: { at: string }) {
  return (
    <div className="flex items-center gap-2.5 py-0.5 text-act-xxs tabular-nums text-text-faint" role="separator">
      <span className="h-px flex-1 bg-line" aria-hidden="true" />
      <span>{dividerText(at)}</span>
      <span className="h-px flex-1 bg-line" aria-hidden="true" />
    </div>
  );
});
