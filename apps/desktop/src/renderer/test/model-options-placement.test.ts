import { describe, expect, it } from "vitest";
import {
  MODEL_OPTIONS_GAP_PX,
  MODEL_OPTIONS_WIDTH_PX,
  modelOptionsShiftUp,
  placeModelOptions,
} from "../components/composer/model-options-placement";

const MENU_WIDTH = 244;
const NEEDED = MODEL_OPTIONS_WIDTH_PX + MODEL_OPTIONS_GAP_PX * 2;

/** 按放置结果算出面板的左右边缘，和浏览器里 `left/right: calc(100% + 8px)` 加负外边距的结果一致。 */
function optionsEdges(menu: { left: number; right: number }, viewportWidth: number) {
  const { side, overlap } = placeModelOptions(menu, viewportWidth);
  const left = side === "right"
    ? menu.right + MODEL_OPTIONS_GAP_PX - overlap
    : menu.left - MODEL_OPTIONS_GAP_PX - MODEL_OPTIONS_WIDTH_PX + overlap;
  return { side, overlap, left, right: left + MODEL_OPTIONS_WIDTH_PX };
}

describe("placeModelOptions", () => {
  it("右边放得下就放右边，不叠", () => {
    expect(placeModelOptions({ left: 115, right: 359 }, 1440)).toEqual({ side: "right", overlap: 0 });
  });

  it("右边刚好放得下（面板加两边各 8px）也算放得下", () => {
    const right = 900 - NEEDED;
    expect(placeModelOptions({ left: right - MENU_WIDTH, right }, 900)).toEqual({ side: "right", overlap: 0 });
    expect(placeModelOptions({ left: right - MENU_WIDTH + 1, right: right + 1 }, 900)).toEqual({ side: "left", overlap: 0 });
  });

  it("右边放不下、左边放得下时放左边，不叠", () => {
    expect(placeModelOptions({ left: 1125, right: 1369 }, 1440)).toEqual({ side: "left", overlap: 0 });
    expect(placeModelOptions({ left: NEEDED, right: NEEDED + MENU_WIDTH }, NEEDED + MENU_WIDTH + 10)).toEqual({ side: "left", overlap: 0 });
  });

  it("两边都放不下时选空得多的一边，叠到面板离窗口边缘 8px", () => {
    // 480px 窗口：跟进输入框的菜单在 59–303，新建页输入框的菜单在 101–345。
    expect(optionsEdges({ left: 59, right: 303 }, 480)).toEqual({ side: "right", overlap: 49, left: 262, right: 472 });
    expect(optionsEdges({ left: 101, right: 345 }, 480)).toEqual({ side: "right", overlap: 91, left: 262, right: 472 });
    expect(optionsEdges({ left: 200, right: 444 }, 480)).toEqual({ side: "left", overlap: 26, left: 8, right: 218 });
  });

  it("两边一样空时放右边", () => {
    expect(placeModelOptions({ left: 118, right: 362 }, 480)).toEqual({ side: "right", overlap: NEEDED - 118 });
  });

  it("菜单在窗口里任何位置，面板都整个留在窗口内（窗口不窄于最小宽度 480px）", () => {
    for (const viewportWidth of [480, 520, 560, 600, 640, 720, 900, 1440]) {
      for (let left = 0; left + MENU_WIDTH <= viewportWidth; left += 1) {
        const edges = optionsEdges({ left, right: left + MENU_WIDTH }, viewportWidth);
        expect(edges.left, `${viewportWidth}px 窗口、菜单左边缘 ${left}`).toBeGreaterThanOrEqual(MODEL_OPTIONS_GAP_PX);
        expect(edges.right, `${viewportWidth}px 窗口、菜单左边缘 ${left}`).toBeLessThanOrEqual(viewportWidth - MODEL_OPTIONS_GAP_PX);
      }
    }
  });
});

describe("modelOptionsShiftUp", () => {
  it("底边在窗口里时不挪", () => {
    expect(modelOptionsShiftUp({ top: 548, bottom: 749 }, 760)).toBe(0);
    expect(modelOptionsShiftUp({ top: 551, bottom: 752 }, 760)).toBe(0);
  });

  it("底边伸出窗口时挪到底边离窗口底 8px", () => {
    // 760px 高的窗口里菜单只剩一行（547–655），Options 329px 高：548–877。
    expect(modelOptionsShiftUp({ top: 548, bottom: 877 }, 760)).toBe(125);
    expect(modelOptionsShiftUp({ top: 551, bottom: 753 }, 760)).toBe(1);
  });

  it("窗口比 Options 矮时顶边停在离窗口顶 8px，不再往上", () => {
    expect(modelOptionsShiftUp({ top: 100, bottom: 429 }, 300)).toBe(92);
    expect(modelOptionsShiftUp({ top: 8, bottom: 337 }, 300)).toBe(0);
    expect(modelOptionsShiftUp({ top: 4, bottom: 333 }, 300)).toBe(0);
  });
});
