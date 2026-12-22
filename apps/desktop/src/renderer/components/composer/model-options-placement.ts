export const MODEL_OPTIONS_WIDTH_PX = 210;
/** Options 和菜单之间、Options 和窗口边缘之间留的空。 */
export const MODEL_OPTIONS_GAP_PX = 8;

export type ModelOptionsPlacement = {
  side: "left" | "right";
  /** 两边都放不下时往菜单上叠多少；放得下时是 0。 */
  overlap: number;
};

/**
 * Options 贴在菜单的哪一边：右边放得下就放右边，否则放左边。
 * 两边都放不下（窗口很窄）时选空得多的那一边，往菜单上叠，叠到面板整个留在窗口里为止。
 */
export function placeModelOptions(menu: { left: number; right: number }, viewportWidth: number): ModelOptionsPlacement {
  const needed = MODEL_OPTIONS_WIDTH_PX + MODEL_OPTIONS_GAP_PX * 2;
  const roomOnRight = viewportWidth - menu.right;
  const roomOnLeft = menu.left;
  if (roomOnRight >= needed) return { side: "right", overlap: 0 };
  if (roomOnLeft >= needed) return { side: "left", overlap: 0 };
  return roomOnRight >= roomOnLeft
    ? { side: "right", overlap: needed - roomOnRight }
    : { side: "left", overlap: needed - roomOnLeft };
}

/**
 * Options 的底边伸出窗口时要往上挪多少：挪到底边离窗口底留出间隔为止，但顶边不挪出窗口。
 * Options 和菜单顶边对齐，菜单矮（模型少）、Options 高（推理档位多）时才会伸出去。
 */
export function modelOptionsShiftUp(options: { top: number; bottom: number }, viewportHeight: number): number {
  const overflow = options.bottom - (viewportHeight - MODEL_OPTIONS_GAP_PX);
  return Math.max(0, Math.min(overflow, options.top - MODEL_OPTIONS_GAP_PX));
}
