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
const NOTE_CLASS = "flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b border-line bg-warning-soft px-3 py-1.5 text-act-xxs text-on-warning";

type Draft = {
  /** 指令文件现在的内容。 */
  readonly saved: string;
  readonly text: string;
  /** 草稿是照着哪一份改的。和 `saved` 不一样：草稿还没保存，指令已经被协调 Agent 或别处改了。 */
  readonly base: string;
  /** 变了就把 `text` 整份写进编辑器（别处改了指令、点了「还原」）。 */
  readonly replaceKey: number;
};

/**
 * 右栏「指令」（规范第 10 节）：这个 Space 里所有成员都要遵守的指令，一份 Markdown。
 * 和「文件」面板用同一个编辑器：预览、源码两种模式都能直接改，⌘S 或「保存」写回；已归档只读。
 * 协调 Agent 也会直接改这个文件：没在改就跟着变，有没保存的草稿就提示，由用户选用哪一份。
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
  // 文件超过上限时这里只有开头一部分，保存会丢掉后面的，所以不让改。
  const oversize = space.instructionsOversize === true;
  const readOnly = space.state === "archived" || oversize;
  const [draft, setDraft] = useState<Draft>(() => {
    const kept = readOnly ? undefined : instructionDrafts.get(spaceId);
    return { saved: space.instructions, text: kept?.text ?? space.instructions, base: kept?.base ?? space.instructions, replaceKey: 0 };
  });
  const [mode, setMode] = useState<PreviewMode>("preview");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const dirty = !readOnly && draft.text !== draft.saved;
  const changedUnder = dirty && draft.base !== draft.saved;

  // 指令被改了（协调 Agent、另一个窗口）：没在改，或者变得只读了，就跟着变；正在改的草稿留着，`base` 不动，于是出提示。
  useEffect(() => {
    setDraft((current) => {
      const next = space.instructions;
      if (readOnly || current.text === current.saved) {
        if (current.saved === next && current.text === next) return current;
        return { saved: next, text: next, base: next, replaceKey: current.replaceKey + (current.text === next ? 0 : 1) };
      }
      if (current.saved === next) return current;
      // 草稿正好和新内容一样（自己刚保存的那份回来了）：不算被别处改过。
      return current.text === next ? { ...current, saved: next, base: next } : { ...current, saved: next };
    });
  }, [space.instructions, readOnly]);

  useEffect(() => {
    instructionDrafts.keep(spaceId, dirty ? { text: draft.text, base: draft.base } : null);
  }, [spaceId, dirty, draft.text, draft.base]);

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
      setDraft((current) => ({ ...current, saved: record.instructions, base: record.instructions }));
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
    setDraft((current) => ({ ...current, text: current.saved, base: current.saved, replaceKey: current.replaceKey + 1 }));
  };
  const keepMine = () => {
    setError(null);
    setDraft((current) => ({ ...current, base: current.saved }));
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
      {oversize ? (
        <div className={NOTE_CLASS} role="status">文件超过 64 KB，只有这里显示的部分生效。请让协调 Agent 精简，或直接改文件。</div>
      ) : changedUnder ? (
        // 这时保存会被后端拒绝一次（文件比草稿新），所以红字不再重复，只留这一条。
        <div className={NOTE_CLASS} role="status">
          <span className="min-w-0 flex-1">指令已被更新，你的改动还没保存。</span>
          <Button variant="ghost" size="xs" disabled={saving} onClick={revert}>载入最新</Button>
          <Button variant="ghost" size="xs" disabled={saving} onClick={keepMine}>保留我的</Button>
        </div>
      ) : error ? (
        <div className="shrink-0 border-b border-line bg-danger-soft px-3 py-1.5 text-act-xxs text-on-danger" role="alert">{error}</div>
      ) : null}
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
              placeholder="所有成员都要遵守的规矩。在对话里让协调 Agent 记下来，或直接在这里写"
              onChange={onChange}
              onSave={() => void save()}
            />
          </Suspense>
        </RightPanelStoreProvider>
      )}
    </div>
  );
}
