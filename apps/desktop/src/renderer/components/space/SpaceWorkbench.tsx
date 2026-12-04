import { Suspense, lazy, useEffect, useRef } from "react";
import { Button } from "../ui/Button";
import { COORD_TAB, tabInfo } from "./model/space-selectors";
import { leaveRemovedSpace } from "./model/space-flow";
import { useSpaceModel, useSpaceStoreActions } from "./model/space-store-registry";
import { selectSpaceUi, useSpaceView, viewActions } from "./model/view-store";
import { useSpaceNav } from "./nav/space-nav-context";
import { SpaceSessionView } from "./session/SpaceSessionView";
import { notifySpace } from "./toast/space-toast";
import { useSpaceLiveEffects } from "./use-space-live-effects";

const SpaceSettingsPage = lazy(() => import("./settings/SpaceSettingsPage").then((module) => ({ default: module.SpaceSettingsPage })));

const SHELL_CLASS = "space-workbench flex h-full min-h-0 min-w-0 flex-col bg-surface pt-[var(--window-chrome-strip-height)]";
const NOTE_CLASS = "m-auto flex items-center gap-2 text-act-sm text-text-muted";

/**
 * Space 的中栏（规范第 6、7 节）：加载中 / 读取失败 / 已被删 → 设置页 → 当前标签的对话。
 * 标签栏放在窗口标题栏中间、Space 名菜单在它右边，都由 WorkbenchLayout 挂；这里只管中间的内容。
 */
export function SpaceWorkbench({ spaceId }: { spaceId: string }) {
  const model = useSpaceModel(spaceId);
  const actions = useSpaceStoreActions(spaceId);
  const nav = useSpaceNav();
  const screen = useSpaceView((state) => state.screen);
  const activeTab = useSpaceView((state) => selectSpaceUi(state, spaceId).activeTab);
  useSpaceLiveEffects(spaceId, activeTab);

  // 正在看的 Space 被删了：toast，切到第一个没归档的 Space，没有就去名册（只做一次）。
  const left = useRef(false);
  useEffect(() => {
    left.current = false;
  }, [spaceId]);
  useEffect(() => {
    if (model.phase !== "missing" || left.current) return;
    left.current = true;
    notifySpace("这个 Space 已被删除");
    leaveRemovedSpace(nav, spaceId);
  }, [model.phase, nav, spaceId]);

  // 正在看的成员被移出（或删除）：关掉它的标签，回到协调 Agent。
  const detail = model.detail;
  const activeKnown = detail ? tabInfo(detail, activeTab) !== null : true;
  useEffect(() => {
    if (!activeKnown && activeTab !== COORD_TAB) viewActions.closeTab(spaceId, activeTab);
  }, [activeKnown, activeTab, spaceId]);

  if (!detail) {
    return (
      <main className={SHELL_CLASS} aria-label="Space">
        {model.phase === "error" ? (
          <p role="alert" className={NOTE_CLASS}>
            读取失败：{model.message ?? "未知错误"}
            <Button variant="secondary" size="sm" onClick={() => actions?.retry()}>重试</Button>
          </p>
        ) : (
          <p role="status" className={NOTE_CLASS}>加载中…</p>
        )}
      </main>
    );
  }
  if (screen === "settings" && detail.space.state !== "archived") {
    return (
      <main className={SHELL_CLASS} aria-label={`${detail.space.name} 设置`}>
        <Suspense fallback={<p role="status" className={NOTE_CLASS}>加载中…</p>}>
          <SpaceSettingsPage spaceId={spaceId} />
        </Suspense>
      </main>
    );
  }
  return (
    <main className={SHELL_CLASS} aria-label={`${detail.space.name}`}>
      <SpaceSessionView spaceId={spaceId} tabKey={activeKnown ? activeTab : COORD_TAB} />
    </main>
  );
}
