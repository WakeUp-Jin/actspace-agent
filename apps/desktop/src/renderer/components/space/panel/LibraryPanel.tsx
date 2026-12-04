import { memo, useCallback, useEffect, useMemo } from "react";
import { BookOpen, File } from "lucide-react";
import type { SpaceLibraryEntry, SpaceMemberView } from "@actspace/shared";
import { PlainButton } from "../../ui/PlainButton";
import { revealSpaceLibraryFile } from "../../../api/spaces";
import { describeFailure } from "../../../hooks/use-async-load";
import { notifySpace } from "../toast/space-toast";
import { useSpaceModel, useSpaceStoreActions } from "../model/space-store-registry";
import type { TabKey } from "../model/space-selectors";
import { PanelEmptyText, gatePanel } from "./panel-gate";
import { fileNameOf, groupLibrary, libraryDate, producerOf } from "./library-model";

const NO_MEMBERS: readonly SpaceMemberView[] = [];

const LibraryRow = /* @__PURE__ */ memo(function LibraryRow({ entry, producer, onOpen }: { entry: SpaceLibraryEntry; producer: string | null; onOpen: (path: string) => void }) {
  const Icon = entry.origin === "artifact" ? File : BookOpen;
  return (
    <PlainButton
      title={entry.path}
      data-library-path={entry.path}
      className="grid w-full grid-cols-[16px_minmax(0,1fr)_auto] items-center gap-2.5 rounded-act-md px-2 py-2 transition-colors duration-(--motion-fast) hover:bg-hover-overlay [cursor:pointer]"
      onClick={() => onOpen(entry.path)}
    >
      <Icon size={14} aria-hidden="true" className="text-text-faint" />
      <span className="min-w-0 overflow-hidden text-ellipsis whitespace-nowrap text-act-sm text-text-main">
        {fileNameOf(entry.path)}
        {producer ? <small className="block text-act-xxs font-normal text-text-faint">来自 {producer}</small> : null}
      </span>
      <span className="whitespace-nowrap text-act-xxs tabular-nums text-text-faint">{libraryDate(entry.modifiedAt)}</span>
    </PlainButton>
  );
});

function GroupTitle({ icon: Icon, children }: { icon: typeof File; children: string }) {
  return (
    <div className="flex items-center gap-1.5 px-2 pb-1 pt-3 text-act-xxs font-semibold text-text-faint">
      <Icon size={12} aria-hidden="true" />
      {children}
    </div>
  );
}

export type LibraryPanelProps = { spaceId: string; tabKey: TabKey };

/** 右栏「库」（规范 10.4）：Agent 的产出和你放进去的文件；点文件在 Finder 里显示。库文件没有推送，进入这个标签时重读一次。 */
export function LibraryPanel({ spaceId }: LibraryPanelProps) {
  const model = useSpaceModel(spaceId);
  const actions = useSpaceStoreActions(spaceId);

  useEffect(() => { actions?.reloadLibrary(); }, [actions]);

  const library = model.library;
  const groups = useMemo(() => (library.status === "ready" ? groupLibrary(library.value) : null), [library]);
  const members = model.detail?.members ?? NO_MEMBERS;

  const reveal = useCallback((path: string) => {
    revealSpaceLibraryFile(spaceId, path).catch((error: unknown) => notifySpace(describeFailure(error, "没能在 Finder 中显示这个文件。")));
  }, [spaceId]);

  const retry = useCallback(() => actions?.reloadLibrary(), [actions]);
  const gate = gatePanel(model, [library], retry);
  if (gate) return <div>{gate}</div>;
  if (!groups || library.status !== "ready") return null;

  return (
    <div data-panel="library">
      <div className="px-1 pb-2.5 pt-0.5 text-act-xs text-text-faint">{library.value.length} 个文件</div>
      {library.value.length === 0 ? <PanelEmptyText>库还是空的。</PanelEmptyText> : null}
      {groups.artifacts.length > 0 ? (
        <>
          <GroupTitle icon={File}>Agent 的产出</GroupTitle>
          {groups.artifacts.map((entry) => <LibraryRow key={entry.path} entry={entry} producer={producerOf(entry, members)} onOpen={reveal} />)}
        </>
      ) : null}
      {groups.added.length > 0 ? (
        <>
          <GroupTitle icon={BookOpen}>你放进去的</GroupTitle>
          {groups.added.map((entry) => <LibraryRow key={entry.path} entry={entry} producer={null} onOpen={reveal} />)}
        </>
      ) : null}
    </div>
  );
}
