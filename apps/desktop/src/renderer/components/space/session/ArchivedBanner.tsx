import { useState } from "react";
import { Archive } from "lucide-react";
import { Button } from "../../ui/Button";
import { restoreSpaceWithToast } from "../dialogs/restore-space";

/** 已归档：整个输入区换成这条横幅（规范第 9、12 节）。 */
export function ArchivedBanner({ spaceId, spaceName }: { spaceId: string; spaceName: string }) {
  const [pending, setPending] = useState(false);
  return (
    <div className="mx-auto flex w-full max-w-(--conversation-content-width) items-center gap-3 px-[var(--conversation-inline-padding)]" role="status">
      <div className="flex min-w-0 flex-1 items-center gap-2.5 rounded-act-lg border border-line bg-surface-subtle px-3 py-2.5 text-act-sm text-text-muted">
        <Archive size={16} className="shrink-0 text-text-faint" aria-hidden="true" />
        <span className="min-w-0 flex-1">这个 Space 已归档，工作记录只读。局部的 Agent 停住了，取回后恢复。</span>
        <Button
          variant="secondary"
          size="sm"
          busy={pending}
          disabled={pending}
          onClick={() => {
            setPending(true);
            void restoreSpaceWithToast(spaceId, spaceName).finally(() => setPending(false));
          }}
        >
          取回
        </Button>
      </div>
    </div>
  );
}
