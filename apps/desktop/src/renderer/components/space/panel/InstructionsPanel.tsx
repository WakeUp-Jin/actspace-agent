import { Suspense, useCallback, useEffect, useRef, useState } from "react";
import { LoaderCircle } from "lucide-react";
import type { SpaceRecord } from "@actspace/shared";
import { updateSpace } from "../../../api/spaces";
import { describeFailure } from "../../../hooks/use-async-load";
import { MarkdownEditor } from "../../markdown-editor";
import { PreviewSourceToggle, type PreviewMode } from "../../right-panel/PreviewSourceToggle";
import { RightPanelStoreProvider } from "../../right-panel/RightPanelContext";
import { Button } from "../../ui/Button";
import { instructionDrafts } from "../model/instruction-drafts";
import { spaceRightPanel } from "../model/space-right-panel";
import type { TabKey } from "../model/space-selectors";
import { useSpaceModel, useSpaceStoreActions } from "../model/space-store-registry";
import { notifySpace } from "../toast/space-toast";
import { gatePanel, PanelEmptyText } from "./panel-gate";

/** Space 指令存成的文件：`<Space 目录>/AGENTS.md`。 */
const FILE_NAME = "AGENTS.md";
const HEADER_CLASS = "flex h-10 shrink-0 items-center gap-1.5 border-b border-line pl-3 pr-2";
const STATE_CLASS = "flex min-h-0 flex-1 items-center justify-center text-text-faint";

type Draft = {
  /** 后端现在存着的内容。 */
  readonly saved: string;
  readonly text: string;
  /** 变了就把 `text` 整份写进编辑器（别处改了指令、点了「还原」）。 */
  readonly replaceKey: number;
};

/**
 * 右栏「指令」（规范第 10 节）：这个 Space 里所有成员都要遵守的指令，一份 Markdown。
 * 和「文件」面板用同一个编辑器：预览、源码两种模式都能直接改，⌘S 或「保存」写回；已归档只读。
 */
export function InstructionsPanel({ spaceId, tabKey }: { spaceId: string; tabKey: TabKey }) {
  const model = useSpaceModel(spaceId);
  const actions = useSpaceStoreActions(spaceId);
  const retry = useCallback(() => actions?.retry(), [actions]);
  const gate = gatePanel(model, [], retry);
  if (gate) return <div className="px-2.5 pt-2.5">{gate}</div>;
  if (!model.detail) return null;
  return <InstructionsEditor key={spaceId} space={model.detail.space} tabKey={tabKey} />;
}

function InstructionsEditor({ space, tabKey }: { space: SpaceRecord; tabKey: TabKey }) {
  const spaceId = space.id;
  const readOnly = space.state === "archived";
  const [draft, setDraft] = useState<Draft>(() => ({
    saved: space.instructions,
    text: readOnly ? space.instructions : instructionDrafts.get(spaceId) ?? space.instructions,
    replaceKey: 0,
  }));
  const [mode, setMode] = useState<PreviewMode>("preview");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const dirty = !readOnly && draft.text !== draft.saved;

  // 别处改了指令：没在改就跟着变；正在改的草稿留着，保存时以草稿为准。
  useEffect(() => {
    setDraft((current) => {
      if (current.saved === space.instructions) return current;
      return current.text === current.saved
        ? { saved: space.instructions, text: space.instructions, replaceKey: current.replaceKey + 1 }
        : { ...current, saved: space.instructions };
    });
  }, [space.instructions]);

  useEffect(() => { instructionDrafts.keep(spaceId, dirty ? draft.text : null); }, [spaceId, dirty, draft.text]);

  const latest = useRef({ draft, dirty, saving });
  latest.current = { draft, dirty, saving };
  const save = useCallback(async () => {
    const now = latest.current;
    if (!now.dirty || now.saving) return;
    const text = now.draft.text;
    setSaving(true);
    setError(null);
    try {
      const record = await updateSpace(spaceId, { instructions: text });
      setDraft((current) => ({ ...current, saved: record.instructions }));
      notifySpace("指令已保存");
    } catch (failure) {
      setError(describeFailure(failure, "没保存成功，请稍后重试。"));
    } finally {
      setSaving(false);
    }
  }, [spaceId]);

  const onChange = useCallback((text: string) => setDraft((current) => (current.text === text ? current : { ...current, text })), []);
  const revert = () => {
    setError(null);
    setDraft((current) => ({ ...current, text: current.saved, replaceKey: current.replaceKey + 1 }));
  };

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-surface" data-panel="instructions">
      <div className={HEADER_CLASS}>
        <span className="min-w-0 truncate text-act-xs font-medium text-text-main">{FILE_NAME}</span>
        {dirty ? <span className="size-1.5 shrink-0 rounded-act-pill bg-warning" role="img" aria-label="有未保存的改动" /> : null}
        <span className="min-w-0 flex-1" />
        <PreviewSourceToggle mode={mode} onChange={setMode} />
        {readOnly ? null : (
          <>
            {dirty ? <Button variant="ghost" size="xs" disabled={saving} onClick={revert}>还原</Button> : null}
            <Button variant="primary" size="xs" busy={saving} disabled={!dirty || saving} onClick={() => void save()}>保存</Button>
          </>
        )}
      </div>
      {error ? <div className="shrink-0 border-b border-line bg-danger-soft px-3 py-1.5 text-act-xxs text-on-danger" role="alert">{error}</div> : null}
      {readOnly && draft.text.trim() === "" ? (
        <PanelEmptyText>暂无指令</PanelEmptyText>
      ) : (
        // 编辑器的宿主要读右栏状态（点文中的链接时用）；远程成员还没有会话时外面没有这一层，这里自己包。
        <RightPanelStoreProvider store={spaceRightPanel(spaceId, tabKey)}>
          <Suspense fallback={<div className={STATE_CLASS}><LoaderCircle size={15} className="animate-spin" aria-label="正在加载编辑器" /></div>}>
            <MarkdownEditor
              value={draft.text}
              docPath={FILE_NAME}
              mode={mode}
              readOnly={readOnly}
              replaceKey={draft.replaceKey}
              placeholder="所有成员都要遵守的规矩，支持 Markdown"
              onChange={onChange}
              onSave={() => void save()}
            />
          </Suspense>
        </RightPanelStoreProvider>
      )}
    </div>
  );
}
