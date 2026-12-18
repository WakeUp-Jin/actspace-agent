/** 悬浮窗位置与展开状态：本机窗口状态，存在数据目录的小 JSON 里，不进设置文件。 */
import { readFile, writeFile } from "node:fs/promises";

export interface FloatWindowState {
  readonly x: number;
  readonly y: number;
  readonly expanded: boolean;
}

export interface Rect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export const FLOAT_WIDTH_COLLAPSED = 340;
export const FLOAT_WIDTH_EXPANDED = 360;
export const FLOAT_HEIGHT_COLLAPSED = 34;
const MARGIN = 16;

export function parseFloatWindowState(raw: string): FloatWindowState | null {
  try {
    const value = JSON.parse(raw) as Partial<FloatWindowState>;
    if (typeof value.x !== "number" || typeof value.y !== "number" || !Number.isFinite(value.x) || !Number.isFinite(value.y)) return null;
    return { x: Math.round(value.x), y: Math.round(value.y), expanded: value.expanded === true };
  } catch {
    return null;
  }
}

export async function readFloatWindowState(file: string): Promise<FloatWindowState | null> {
  const raw = await readFile(file, "utf8").catch(() => null);
  return raw === null ? null : parseFloatWindowState(raw);
}

export async function writeFloatWindowState(file: string, state: FloatWindowState): Promise<void> {
  await writeFile(file, `${JSON.stringify(state)}\n`, "utf8");
}

/** 只在越界时留出边距，保留用户主动贴边摆放的位置。 */
function fitAxis(value: number, start: number, available: number, length: number): number {
  const space = Math.max(0, available - length);
  const margin = Math.min(MARGIN, Math.floor(space / 2));
  if (value < start) return start + margin;
  if (value > start + space) return start + space - margin;
  return value;
}

/** 按标题栏中心选择屏幕，恢复和展开时同时保证右侧按钮和下方读数可见。 */
export function resolveFloatPosition(
  saved: Pick<FloatWindowState, "x" | "y"> | null, width: number, workAreas: readonly Rect[], primary: Rect, height = FLOAT_HEIGHT_COLLAPSED,
): { x: number; y: number } {
  const display = saved && workAreas.find(area => saved.x + width / 2 >= area.x && saved.x + width / 2 <= area.x + area.width
    && saved.y >= area.y && saved.y + FLOAT_HEIGHT_COLLAPSED / 2 <= area.y + area.height);
  const area = display ?? primary;
  return {
    x: fitAxis(display && saved ? saved.x : primary.x + primary.width - width - MARGIN, area.x, area.width, width),
    y: fitAxis(display && saved ? saved.y : primary.y + MARGIN, area.y, area.height, height),
  };
}
