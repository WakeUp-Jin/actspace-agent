import { viewResetHooks } from "./view-store";

/**
 * 右栏「指令」里还没保存的草稿，按 Space 记（只在这个窗口、这次打开里有效）。
 * 切到别的右栏标签、别的成员标签、收起右栏时面板会卸载，草稿留在这里，回来接着改。
 */
const drafts = new Map<string, string>();

export const instructionDrafts = {
  get: (spaceId: string): string | undefined => drafts.get(spaceId),
  /** `draft` 和已保存的一样（或没有）就不留。 */
  keep(spaceId: string, draft: string | null): void {
    if (draft === null) drafts.delete(spaceId);
    else drafts.set(spaceId, draft);
  },
};

viewResetHooks.add(() => drafts.clear());
