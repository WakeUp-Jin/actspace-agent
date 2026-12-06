import { memo, useCallback, useEffect } from "react";
import { File } from "lucide-react";
import type { SpaceLibraryEntry } from "@actspace/shared";
import { PlainButton } from "../../ui/PlainButton";
import { revealSpaceLibraryFile } from "../../../api/spaces";
import { describeFailure } from "../../../hooks/use-async-load";
import { notifySpace } from "../toast/space-toast";
import { useSpaceModel, useSpaceStoreActions } from "../model/space-store-registry";
import type { TabKey } from "../model/space-selectors";
import { PanelEmptyText, gatePanel } from "./panel-gate";
import { libraryDate } from "./library-model";

const LibraryRow = /* @__PURE__ */ memo(function LibraryRow({ entry, onOpen }: { entry: SpaceLibraryEntry; onOpen: (path: string) => void }) {
  return (
    <PlainButton
      title={entry.path}
      data-library-path={entry.path}
      className="grid w-full grid-cols-[16px_minmax(0,1fr)_auto] items-center gap-2.5 rounded-act-md px-2 py-2 transition-colors duration-(--motion-fast) hover:bg-hover-overlay [cursor:pointer]"
      onClick={() => onOpen(entry.path)}
    >
      <File size={14} aria-hidden="true" className="text-text-faint" />
      <span className={`min-w-0 overflow-hidden text-ellipsis whitespace-nowrap text-act-sm ${entry.exists ? "text-text-main" : "text-text-faint line-through"}`}>{entry.name}</span>
      <span className="whitespace-nowrap text-act-xxs tabular-nums text-text-faint">{entry.deliveredBy.name} · {libraryDate(entry.deliveredAt)}</span>
    </PlainButton>
  );
});

export type LibraryPanelProps = { spaceId: string; tabKey: TabKey };

/** 右栏「库」：Space 交付过的文件（`present` 的记录）；点文件在 Finder 里显示。库没有推送，进入这个标签时重读一次。 */
export function LibraryPanel({ spaceId }: LibraryPanelProps) {
  const model = useSpaceModel(spaceId);
  const actions = useSpaceStoreActions(spaceId);

  useEffect(() => { actions?.reloadLibrary(); }, [actions]);

  const library = model.library;

  const reveal = useCallback((path: string) => {
    revealSpaceLibraryFile(spaceId, path).catch((error: unknown) => notifySpace(describeFailure(error, "没能在 Finder 中显示这个文件。")));
  }, [spaceId]);

  const retry = useCallback(() => actions?.reloadLibrary(), [actions]);
  const gate = gatePanel(model, [library], retry);
  if (gate) return <div>{gate}</div>;
  if (library.status !== "ready") return null;

  return (
    <div data-panel="library">
      <div className="px-1 pb-2.5 pt-0.5 text-act-xs text-text-faint">{library.value.length} 个文件</div>
      {library.value.length === 0 ? <PanelEmptyText>库还是空的。</PanelEmptyText> : null}
      {library.value.map((entry) => <LibraryRow key={entry.path} entry={entry} onOpen={reveal} />)}
    </div>
  );
}
