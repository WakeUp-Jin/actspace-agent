import { expect, it, vi } from "vitest";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SettingsPage } from "../components/settings/SettingsPage";
import { TooltipProvider } from "../components/ui/Tooltip";
import { createModelConnectionsMock } from "../mock/model-connections-fixture";
import { setupBridge } from "./helpers/bridge";

it.each(["重试", "取消"])("模型保存通知先于响应、回读延迟，部分失败后%s只处理未落盘项", async (action) => {
  const api = createModelConnectionsMock();
  const stale = await api.list!();
  const delayed = Promise.withResolvers<typeof stale>();
  const list = vi.fn(api.list!);
  const notify = () => bridge.emit("settingsChanged", { revision: "updated", changedNamespaces: ["models"] });
  const add = vi.fn(api.addModels!).mockImplementationOnce(async input => {
    const result = await api.addModels!(input);
    notify();
    return result;
  });
  const remove = vi.fn(api.removeModel!).mockImplementationOnce(async input => {
    const result = await api.removeModel!(input);
    notify();
    return result;
  }).mockRejectedValueOnce(new Error("第二次移除失败"));
  const bridge = setupBridge({
    "modelConnections.list": list,
    "modelConnections.probe": api.probe!,
    "modelConnections.addModels": add,
    "modelConnections.removeModel": remove,
  });
  render(<TooltipProvider><SettingsPage onBack={() => {}} initialSection="model" /></TooltipProvider>);
  await userEvent.click(await screen.findByRole("button", { name: /^Claude 中转/ }));
  const open = async () => {
    await userEvent.click(await screen.findByRole("button", { name: "获取可用模型" }));
    return within(await screen.findByRole("dialog"));
  };
  const dialog = await open();
  for (const name of ["GPT-5 mini", "Claude Sonnet 4.5", "qwen3-coder-plus"]) {
    await userEvent.click(dialog.getByRole("checkbox", { name }));
  }
  // 两次成功的写入都先发通知，直到下一次写入失败后后台回读才结束。
  list.mockReturnValueOnce(delayed.promise).mockReturnValueOnce(delayed.promise);
  await userEvent.click(dialog.getByRole("button", { name: "保存" }));
  expect(await dialog.findByRole("alert")).toHaveTextContent("第二次移除失败");
  await act(async () => delayed.resolve(stale));
  expect(dialog.getByText(/^已选/)).toHaveTextContent("已选 2 个 · 移除 1 个");
  expect(dialog.getByRole("checkbox", { name: "GPT-5 mini" })).toBeChecked();
  expect(dialog.getByRole("checkbox", { name: "qwen3-coder-plus" })).not.toBeChecked();
  // 再到的设置通知不论读取成功或失败，都不能抹掉保存错误或触发重复写入。
  if (action === "重试") list.mockRejectedValueOnce(new Error("读取失败"));
  await act(async () => notify());
  expect(dialog.getByRole("alert")).toHaveTextContent("第二次移除失败");
  expect(dialog.getByText(/^已选/)).toHaveTextContent("已选 2 个 · 移除 1 个");
  await userEvent.click(dialog.getByRole("button", { name: action === "重试" ? "保存" : "取消" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(add).toHaveBeenCalledTimes(1);
  expect(remove).toHaveBeenCalledTimes(action === "重试" ? 3 : 2);
  if (action === "重试") expect(remove.mock.calls[2]).toEqual(remove.mock.calls[1]);
  const reopened = await open();
  expect(reopened.queryByRole("alert")).toBeNull();
  expect(reopened.getByRole("checkbox", { name: "Claude Sonnet 4.5" })).not.toBeChecked();
  expect(reopened.getByRole("checkbox", { name: "GPT-5 mini" })).toBeChecked();
  expect(reopened.getByRole("checkbox", { name: "qwen3-coder-plus" })).toHaveAttribute("aria-checked", String(action === "取消"));
});
