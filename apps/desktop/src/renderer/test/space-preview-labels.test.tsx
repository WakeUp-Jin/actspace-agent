import { act, cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { spaceRightPanel } from "../components/space/model/space-right-panel";
import { COORD_TAB } from "../components/space/model/space-selectors";
import { viewStore } from "../components/space/model/view-store";
import { SpaceRightPanel } from "../components/space/SpaceRightPanel";

vi.mock("../components/space/model/space-store-registry", () => ({
  useSpaceModel: () => ({ detail: null }),
}));

afterEach(() => {
  cleanup();
  viewStore.reset();
});

const panel = () => spaceRightPanel("sample", COORD_TAB).getValue();
const tab = (name: string) => screen.getByRole("tab", { name });

it("保留后再打开同名文件，两处标签和关闭按钮都显示目录，关闭一个后恢复文件名", async () => {
  const user = userEvent.setup();
  const draft = { kind: "image" as const, id: "draft", title: "logo.png", src: "", relativePath: "设计/初稿/logo.png" };
  panel().openTab(draft);
  panel().keepPreview(draft.id);
  render(<SpaceRightPanel spaceId="sample" />);
  const original = tab("logo.png");
  const scroller = original.closest("[data-tab-id]")!.parentElement!;
  Object.defineProperties(scroller, { clientWidth: { value: 120 }, scrollWidth: { value: 580 } });
  act(() => panel().openTab({ ...draft, id: "final", relativePath: "设计/定稿/logo.png" }));
  expect(tab("logo.png（初稿）")).toBe(original);
  expect(original).toHaveAttribute("title", "设计/初稿/logo.png");
  expect(tab("logo.png（定稿）")).toHaveAttribute("title", "设计/定稿/logo.png（双击保留）");
  expect(screen.getByRole("button", { name: "关闭 logo.png（定稿）" })).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "所有标签页" }));
  const menu = within(screen.getByRole("menu"));
  expect(menu.getByRole("menuitemradio", { name: "logo.png（初稿）" })).toHaveAttribute("title", "设计/初稿/logo.png");
  expect(menu.getByRole("menuitemradio", { name: "logo.png（定稿）" })).toHaveAttribute("aria-checked", "true");
  await user.click(menu.getByRole("menuitem", { name: "关闭 logo.png（定稿）" }));
  expect(tab("logo.png")).toBe(original);
  expect(original).toHaveAttribute("aria-selected", "true");
  expect(original).toHaveAttribute("title", "设计/初稿/logo.png");
  expect(panel().tabs).toEqual([draft]);
});

it("本地、远端只读文件的父目录相同时，取上层有区别的目录", () => {
  const title = "inspect.log";
  const first = { kind: "text" as const, id: "local", title, content: "", relativePath: "本周/周一/logs/inspect.log" };
  panel().openTab(first);
  panel().keepPreview(first.id);
  const remote = { kind: "text" as const, id: "remote", title, content: "", displayPath: "本周\\周二\\logs\\inspect.log" };
  panel().openTab(remote);
  render(<SpaceRightPanel spaceId="sample" />);
  expect(tab("inspect.log（周一）")).toHaveAttribute("title", first.relativePath);
  expect(tab("inspect.log（周二）")).toHaveAttribute("title", `${remote.displayPath}（双击保留）`);
});

it("无路径的同名附件用序号区分，不显示内部标识", () => {
  const photo = { kind: "image" as const, id: "composer-attachment:internal", title: "照片.png", src: "" };
  panel().openTab(photo);
  panel().keepPreview(photo.id);
  panel().openTab({ ...photo, id: "composer-attachment:second" });
  render(<SpaceRightPanel spaceId="sample" />);
  expect(tab("照片.png（1）")).toHaveAttribute("title", "照片.png（1）");
  expect(tab("照片.png（2）")).toHaveAttribute("title", "照片.png（2）（双击保留）");
});
