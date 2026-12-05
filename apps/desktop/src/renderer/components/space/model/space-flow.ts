import type { SpaceNav } from "../nav/space-nav-context";
import { firstActiveSpace, spaceListStore } from "./space-list-store";
import { viewActions } from "./view-store";

/**
 * 几个跨页面的「做完之后去哪」：归档、删除 Space 的对话框、设置页、别处发现 Space 被删时共用。
 * 导航对象由调用方从 `useSpaceNav()` 带进来。
 */

/** 删了一个 Space：忘掉它的界面状态，切到第一个没归档的 Space，没有就去名册（规范第 12 节）。 */
export function leaveRemovedSpace(nav: SpaceNav, removedId: string): void {
  viewActions.forgetSpace(removedId);
  const next = firstActiveSpace(spaceListStore.getState().spaces, removedId);
  if (next) nav.openSpace(next.id);
  else nav.openRoster();
}

/**
 * 归档完成：已归档的 Space 不在左栏，所以离开它，切到第一个没归档的 Space，没有就去名册。
 * 界面状态留着，并把它停在协调 Agent 的标签上：之后从「设置 › 归档」打开时从这里看起。
 */
export function afterSpaceArchived(nav: SpaceNav, spaceId: string): void {
  viewActions.closeSettings();
  viewActions.activateTab(spaceId, "coordinator");
  const next = firstActiveSpace(spaceListStore.getState().spaces, spaceId);
  if (next) nav.openSpace(next.id);
  else nav.openRoster();
}
