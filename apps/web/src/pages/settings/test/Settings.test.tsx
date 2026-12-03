import { act, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { realHosts, renderWithStore } from "../../test-support";
import { ServerPage } from "../ServerPage";
import { SettingsPage } from "../SettingsPage";

beforeEach(() => { localStorage.clear(); history.replaceState({ app: true }, "", "/settings"); });
const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });

it("lists servers, an add button, the appearance control and the footer line", async () => {
  const { store } = await realHosts({ pair: ["a", "b"] });
  renderWithStore(store, <SettingsPage />);
  expect(screen.getByText("办公室")).toBeVisible();
  expect(screen.getByText("家里")).toBeVisible();
  expect(screen.getByText("添加服务器")).toBeVisible();
  expect(screen.getByRole("radiogroup", { name: "主题" })).toBeVisible();
  expect(screen.getByRole("radio", { name: "跟随系统" })).toBeVisible();
  expect(document.body.textContent).toContain("ActSpace 手机端 · 网页");
  expect(document.body.textContent).toContain("连接未加密，只在信任的网络使用");
  await userEvent.click(screen.getByText("办公室"));
  expect(location.pathname).toBe("/settings/servers/a");
});

it("switches the theme preference", async () => {
  const { store } = await realHosts();
  renderWithStore(store, <SettingsPage />);
  await userEvent.click(screen.getByRole("radio", { name: "深色" }));
  expect(screen.getByRole("radio", { name: "深色" })).toHaveAttribute("aria-checked", "true");
  expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
});

it("renames a server in the detail page", async () => {
  const { store } = await realHosts();
  renderWithStore(store, <ServerPage hostId="a" />);
  const input = screen.getByLabelText("名字");
  await userEvent.clear(input);
  await userEvent.type(input, "机房{Enter}");
  expect(store.getState().hosts[0].name).toBe("机房");
});

it("removes a server only after the in-page confirmation", async () => {
  const { store } = await realHosts();
  renderWithStore(store, <ServerPage hostId="a" />);
  await userEvent.click(screen.getByRole("button", { name: "断开并移除" }));
  expect(screen.getByText(/移除后这个网页不再连这台服务器/)).toBeVisible();
  expect(document.body.textContent).toContain("actspace-agent revoke");
  expect(store.getState().hosts).toHaveLength(1);
  await userEvent.click(screen.getByRole("button", { name: "移除" }));
  await settle();
  expect(store.getState().hosts).toHaveLength(0);
  expect(location.pathname).toBe("/settings");
});

it("can cancel the removal", async () => {
  const { store } = await realHosts();
  renderWithStore(store, <ServerPage hostId="a" />);
  await userEvent.click(screen.getByRole("button", { name: "断开并移除" }));
  await userEvent.click(screen.getByRole("button", { name: "取消" }));
  expect(screen.getByRole("button", { name: "断开并移除" })).toBeVisible();
});

it("offers an in-place re-pair for a server that was removed on the host", async () => {
  const { store, factory } = await realHosts({ pair: ["a", "b"] });
  act(() => { factory.forHost("a")[0].close(4003); });
  renderWithStore(store, <ServerPage hostId="a" />);
  expect(screen.getByRole("alert")).toHaveTextContent("这台设备已在服务器上被移除，重新配对后才能用");
  await userEvent.type(screen.getByLabelText(/在服务器上运行/), "K7QD-M2XP");
  await userEvent.click(screen.getByRole("button", { name: "重新配对" }));
  await settle();
  expect(store.getState().hosts.find(host => host.hostId === "a")?.status).toBe("ready");
  expect(store.getState().hosts).toHaveLength(2);
});
