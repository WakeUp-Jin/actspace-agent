import { useMemo, useState } from "react";
import type { SpaceSummary } from "@actspace/shared";
import { SettingGroup } from "../SettingsPrimitives";
import { Button } from "../../ui/Button";
import { SpaceAvatar } from "../../space/avatar/AgentAvatar";
import { restoreSpaceWithToast } from "../../space/dialogs/restore-space";
import { sortSpaces } from "../../space/model/space-list-store";
import { useSpaceList } from "../../space/model/use-space-list";
import { useSpaceNav } from "../../space/nav/space-nav-context";

/**
 * 「设置 › 归档」里的已归档 Space：左栏不放已归档的 Space，都在这里。
 * 每行头像、名字、「工作目录 · N 个成员」，右侧「打开」（只读地看）和「取回」。
 * 列表跟左栏共用实时的 Space 列表，取回后这里自动消失、左栏自动出现；没有已归档的 Space 时整组不显示。
 */
export function ArchivedSpacesSection() {
  const nav = useSpaceNav();
  const { spaces } = useSpaceList();
  const archived = useMemo(() => sortSpaces(spaces).filter((space) => space.state === "archived"), [spaces]);
  const [restoringId, setRestoringId] = useState<string | null>(null);

  if (archived.length === 0) return null;

  const restore = (space: SpaceSummary) => {
    setRestoringId(space.id);
    void restoreSpaceWithToast(space.id, space.name).finally(() => setRestoringId(null));
  };

  return (
    <SettingGroup title="Space" headingLevel={3}>
      {archived.map((space) => {
        const restoring = restoringId === space.id;
        return (
          <div key={space.id} className="flex min-h-[52px] items-center justify-between gap-4 px-4 py-2.5" data-space-id={space.id}>
            <div className="flex min-w-0 flex-1 items-center gap-3">
              <SpaceAvatar avatar={space.avatar} size={22} />
              <div className="min-w-0 flex-1">
                <div className="truncate text-act-sm font-medium text-text-main">{space.name}</div>
                <div className="mt-0.5 flex min-w-0 gap-x-3 text-act-xs text-text-muted">
                  <span className="min-w-0 truncate" title={space.workDir ?? undefined}>{space.workDir ?? "默认工作区"}</span>
                  <span className="shrink-0">{space.memberCount} 个成员</span>
                </div>
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <Button variant="ghost" onClick={() => nav.openSpace(space.id)} disabled={restoring}>打开</Button>
              <Button busy={restoring} disabled={restoring} onClick={() => restore(space)}>
                {restoring ? "取回中…" : "取回"}
              </Button>
            </div>
          </div>
        );
      })}
    </SettingGroup>
  );
}
