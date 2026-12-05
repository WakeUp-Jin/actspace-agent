import type { BoardTask } from "@actspace/shared";
import { useSpaceSlice } from "./use-space-slice";

const sameTask = (a: BoardTask, b: BoardTask): boolean => a === b || (a.status === b.status && a.title === b.title && a.detail === b.detail && a.assignee === b.assignee);

/** 看板里这条任务现在的样子（状态、标题、具体要求会变）；看板还没读到时用派活那一刻的。 */
export function useCurrentTask(spaceId: string, task: BoardTask): BoardTask {
  return useSpaceSlice(spaceId, (model) => (model.board.status === "ready" ? model.board.value.tasks.find((item) => item.id === task.id) ?? task : task), sameTask);
}
