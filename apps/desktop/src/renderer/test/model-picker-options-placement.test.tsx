import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ModelPicker, type ModelOptionsPanel } from "../components/composer/ModelPicker";
import type { ModelCatalog } from "../target/use-model-catalog";

const catalog: ModelCatalog = {
  source: "local-providers",
  groups: [{ key: "provider", label: "供应商", models: [{ id: "model-a", label: "模型甲" }, { id: "model-b", label: "模型乙" }] }],
};
const panel: ModelOptionsPanel = { editable: () => true, render: (modelId) => <div>{modelId} 的选项</div> };

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

type Layout = {
  viewport: { width: number; height: number };
  menu: { left: number; right: number; top: number };
  optionsHeight: number;
};

// jsdom 不做布局：菜单的位置、Options 的高度和窗口大小由用例给，断言组件按这些数把 Options 放在哪。
// Options 的纵向位置按它自己的内联 top 算，和浏览器里相对菜单绝对定位的结果一致。
// 真实浏览器里面板的四边是否留在窗口内由 `pnpm --filter @actspace/desktop test:control-bounds` 量。
async function openOptions({ viewport, menu, optionsHeight }: Layout): Promise<HTMLElement> {
  vi.stubGlobal("innerWidth", viewport.width);
  vi.stubGlobal("innerHeight", viewport.height);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    if (this.classList.contains("model-menu")) return new DOMRect(menu.left, menu.top, menu.right - menu.left, 108);
    if (this.classList.contains("model-options-menu")) {
      return new DOMRect(0, menu.top + Number.parseFloat(this.style.top), 210, optionsHeight);
    }
    return new DOMRect();
  });
  render(
    <ModelPicker
      open
      onOpenChange={() => {}}
      triggerLabel="模型甲"
      triggerTitle="模型甲"
      catalog={catalog}
      selectedModelId="model-a"
      onSelect={() => {}}
      optionsPanel={panel}
    />,
  );
  await userEvent.setup().click(screen.getByRole("button", { name: "编辑 model-a 选项" }));
  const options = document.querySelector<HTMLElement>(".model-options-menu");
  if (!options) throw new Error("Options 没有渲染");
  return options;
}

const RIGHT_SIDE_CLASS = "left-[calc(100%_+_8px)]";
const LEFT_SIDE_CLASS = "right-[calc(100%_+_8px)]";
const SHORT_OPTIONS = { top: 547, optionsHeight: 70 };

describe("ModelPicker Options 的左右位置", () => {
  it("右边放得下时贴在菜单右边", async () => {
    const options = await openOptions({ viewport: { width: 1440, height: 760 }, menu: { left: 115, right: 359, top: SHORT_OPTIONS.top }, optionsHeight: SHORT_OPTIONS.optionsHeight });
    expect(options).toHaveClass(RIGHT_SIDE_CLASS);
    expect(options.style.marginLeft).toBe("");
    expect(options.style.marginRight).toBe("");
  });

  it("右边放不下、左边放得下时贴在菜单左边", async () => {
    const options = await openOptions({ viewport: { width: 1440, height: 760 }, menu: { left: 1125, right: 1369, top: SHORT_OPTIONS.top }, optionsHeight: SHORT_OPTIONS.optionsHeight });
    expect(options).toHaveClass(LEFT_SIDE_CLASS);
    expect(options.style.marginLeft).toBe("");
    expect(options.style.marginRight).toBe("");
  });

  // 480px 窗口里跟进输入框的模型菜单在 59–303：右边 177px、左边 59px，都放不下 210px 的面板加两边各 8px。
  it("两边都放不下时放在空得多的右边，往菜单上叠到右边缘离窗口 8px", async () => {
    const options = await openOptions({ viewport: { width: 480, height: 760 }, menu: { left: 59, right: 303, top: SHORT_OPTIONS.top }, optionsHeight: SHORT_OPTIONS.optionsHeight });
    expect(options).toHaveClass(RIGHT_SIDE_CLASS);
    // 面板左边缘 = 303 + 8 - 49 = 262，右边缘 = 262 + 210 = 472 = 480 - 8。
    expect(options.style.marginLeft).toBe("-49px");
    expect(options.style.marginRight).toBe("");
  });

  it("两边都放不下、左边空得多时放在左边，往菜单上叠到左边缘离窗口 8px", async () => {
    const options = await openOptions({ viewport: { width: 480, height: 760 }, menu: { left: 200, right: 444, top: SHORT_OPTIONS.top }, optionsHeight: SHORT_OPTIONS.optionsHeight });
    expect(options).toHaveClass(LEFT_SIDE_CLASS);
    // 面板右边缘 = 200 - 8 + 26 = 218，左边缘 = 218 - 210 = 8。
    expect(options.style.marginRight).toBe("-26px");
    expect(options.style.marginLeft).toBe("");
  });
});

describe("ModelPicker Options 的上下位置", () => {
  it("底边在窗口里时和菜单顶边对齐", async () => {
    const options = await openOptions({ viewport: { width: 900, height: 760 }, menu: { left: 648, right: 892, top: 547 }, optionsHeight: 201 });
    expect(options.style.top).toBe("0px");
  });

  // 模型少（菜单矮）、推理档位多（Options 高）时：菜单 547–655，Options 329px 高，从 547 往下到 876，伸出 760px 的窗口。
  it("底边伸出窗口时往上挪到底边离窗口 8px", async () => {
    const options = await openOptions({ viewport: { width: 900, height: 760 }, menu: { left: 648, right: 892, top: 547 }, optionsHeight: 329 });
    // 往上挪 876 - (760 - 8) = 124px：Options 在 423–752。
    expect(options.style.top).toBe("-124px");
  });

  it("窗口比 Options 还矮时顶边停在离窗口 8px 的地方", async () => {
    const options = await openOptions({ viewport: { width: 900, height: 300 }, menu: { left: 648, right: 892, top: 100 }, optionsHeight: 329 });
    expect(options.style.top).toBe("-92px");
  });
});

describe("ModelPicker Options 随窗口变化", () => {
  // Options 的位置是点「编辑」时按当时的窗口算的；窗口大小变了以后这个位置不再可靠，和列表滚动一样直接收起。
  it("窗口大小变化时收起", async () => {
    await openOptions({ viewport: { width: 900, height: 760 }, menu: { left: 648, right: 892, top: 547 }, optionsHeight: 201 });
    fireEvent(window, new Event("resize"));
    expect(document.querySelector(".model-options-menu")).not.toBeInTheDocument();
    expect(screen.getByRole("menu", { name: "模型" })).toBeInTheDocument();
  });
});
