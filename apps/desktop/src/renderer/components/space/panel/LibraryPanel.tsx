import { memo, useCallback, useEffect } from "react";
import { File, FileCode, FileImage, FileText } from "lucide-react";
import type { SpaceLibraryEntry } from "@actspace/shared";
import { PlainButton } from "../../ui/PlainButton";
import { AgentAvatar } from "../avatar/AgentAvatar";
import { ServerTag } from "../roster/ServerTag";
import { revealSpaceLibraryFile } from "../../../api/spaces";
import { describeFailure } from "../../../hooks/use-async-load";
import { notifySpace } from "../toast/space-toast";
import type { SpaceLiveEvent } from "../model/space-store";
import { useSpaceLive, useSpaceModel, useSpaceStoreActions } from "../model/space-store-registry";
import type { TabKey } from "../model/space-selectors";
import { PanelEmptyText, gatePanel } from "./panel-gate";
import { libraryFileKind, libraryServerSender, libraryTail } from "./library-model";

const ROW_CLASS = "flex h-8 w-full items-center gap-2 rounded-act-md px-2 text-act-sm";
const ICONS = { text: FileText, image: FileImage, code: FileCode, file: File } as const;

const LibraryRow = /* @__PURE__ */ memo(function LibraryRow({ entry, onOpen }: { entry: SpaceLibraryEntry; onOpen: (path: string) => void }) {
  const Icon = ICONS[libraryFileKind(entry.name)];
  const server = libraryServerSender(entry);
  const tail = libraryTail(entry);
  const content = (
    <>
      <Icon size={14} aria-hidden="true" className="shrink-0 text-text-faint" />
      <span className={`min-w-0 flex-1 overflow-hidden text-ellipsis whitespace-nowrap ${entry.exists ? "text-text-main" : "text-text-faint line-through"}`}>{entry.name}</span>
      {server ? (
        <span data-library-sender="server" className="flex shrink-0 items-center gap-1.5 whitespace-nowrap text-act-xs text-text-faint">
          <AgentAvatar id={server.agentId} size={18} />
          <span className="max-w-[96px] truncate text-text-muted">{server.name}</span>
          <ServerTag />
          {server.time ? <span className="tabular-nums">{server.time}</span> : null}
        </span>
      ) : (
        <span className="shrink-0 whitespace-nowrap text-act-xs tabular-nums text-text-faint">{tail}</span>
      )}
    </>
  );
  // 文件已经被删或挪走：整行不能点（不是置灰的按钮），悬停仍能看到完整路径。
  if (!entry.exists) return <div title={entry.path} data-library-path={entry.path} data-gone="true" className={ROW_CLASS}>{content}</div>;
  return (
    <PlainButton
      title={entry.path}
      data-library-path={entry.path}
      className={`${ROW_CLASS} transition-colors duration-(--motion-fast) hover:bg-hover-overlay [cursor:pointer]`}
      onClick={() => onOpen(entry.path)}
    >
      {content}
    </PlainButton>
  );
});

export type LibraryPanelProps = { spaceId: string; tabKey: TabKey };

/** 右栏「库」：Space 交付过的文件，一行一个（库设计文档 §2）；点文件在 Finder 里显示。库没有自己的推送：进入标签时重读；开着的时候，成员交回一轮结果（本机、远程都会发一条结果通知，交付记录在它之前已经写好）就再读一次。 */
export function LibraryPanel({ spaceId }: LibraryPanelProps) {
  const model = useSpaceModel(spaceId);
  const actions = useSpaceStoreActions(spaceId);

  useEffect(() => { actions?.reloadLibrary(); }, [actions]);
  const onLive = useCallback((event: SpaceLiveEvent) => {
    if (event.type === "message" && event.entry.kind === "result") actions?.reloadLibrary();
  }, [actions]);
  useSpaceLive(spaceId, onLive);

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
      {library.value.length === 0 ? <PanelEmptyText>库还是空的。</PanelEmptyText> : <div className="px-2 pb-1.5 pt-0.5 text-act-xs text-text-faint">{library.value.length} 个文件</div>}
      {library.value.map((entry) => <LibraryRow key={entry.path} entry={entry} onOpen={reveal} />)}
    </div>
  );
}
