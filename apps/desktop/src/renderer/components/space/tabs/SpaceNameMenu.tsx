import { useState } from "react";
import { ChevronDown, Settings } from "lucide-react";
import { Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from "../../ui/Menu";
import { ArchiveSpaceDialog } from "../dialogs/ArchiveSpaceDialog";
import { DeleteSpaceDialog } from "../dialogs/DeleteSpaceDialog";
import { restoreSpaceWithToast } from "../dialogs/restore-space";
import { SpaceInstructionsDialog } from "../dialogs/SpaceInstructionsDialog";
import { useSpaceModel } from "../model/space-store-registry";
import { viewActions } from "../model/view-store";
import { PlainButton } from "../../ui/PlainButton";

const NO_DRAG = "[-webkit-app-region:no-drag]";
const TRIGGER_CLASS = `inline-flex h-[26px] max-w-[220px] items-center gap-1.5 rounded-act-md px-2 text-act-sm text-text-muted transition-colors duration-(--motion-fast) hover:bg-hover-overlay hover:text-text-main focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-focus-ring ${NO_DRAG}`;

type Dialogs = "instructions" | "archive" | "delete" | null;

/**
 * 标签栏最右一个按钮：齿轮加 Space 名加下箭头（≤900 只剩齿轮和箭头），只在 Space 对话里出现（规范第 5 节）。
 * 已归档的 Space：没有「Space 设置」「订阅」，多一个「取回这个 Space」。
 */
export function SpaceNameMenu({ spaceId }: { spaceId: string }) {
  const model = useSpaceModel(spaceId);
  const [dialog, setDialog] = useState<Dialogs>(null);
  const space = model.detail?.space;
  if (!space) return null;
  const archived = space.state === "archived";
  return (
    <>
      <Menu>
        <MenuTrigger asChild>
          <PlainButton type="button" className={TRIGGER_CLASS} aria-label={`${space.name} 菜单`}>
            <Settings size={14} aria-hidden="true" />
            <span className="min-w-0 truncate max-[900px]:hidden">{space.name}</span>
            <ChevronDown size={12} aria-hidden="true" />
          </PlainButton>
        </MenuTrigger>
        <MenuContent align="end" className="w-[188px]">
          {archived ? null : (
            <>
              <MenuItem onSelect={() => viewActions.openSettings("basic")}>Space 设置</MenuItem>
              <MenuItem onSelect={() => viewActions.openSettings("subscriptions")}>订阅</MenuItem>
            </>
          )}
          <MenuItem onSelect={() => setDialog("instructions")}>说明</MenuItem>
          {archived ? <MenuItem onSelect={() => void restoreSpaceWithToast(space.id, space.name)}>取回这个 Space</MenuItem> : null}
          <MenuSeparator />
          {archived ? null : <MenuItem danger onSelect={() => setDialog("archive")}>归档…</MenuItem>}
          <MenuItem danger onSelect={() => setDialog("delete")}>删除…</MenuItem>
        </MenuContent>
      </Menu>
      <SpaceInstructionsDialog open={dialog === "instructions"} onOpenChange={(open) => setDialog(open ? "instructions" : null)} space={space} readOnly={archived} />
      <ArchiveSpaceDialog open={dialog === "archive"} onOpenChange={(open) => setDialog(open ? "archive" : null)} spaceId={space.id} spaceName={space.name} />
      <DeleteSpaceDialog open={dialog === "delete"} onOpenChange={(open) => setDialog(open ? "delete" : null)} spaceId={space.id} spaceName={space.name} />
    </>
  );
}
