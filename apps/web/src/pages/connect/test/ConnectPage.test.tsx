import { act, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { realHosts, renderWithStore } from "../../test-support";
import { ConnectPage } from "../ConnectPage";

beforeEach(() => { localStorage.clear(); history.replaceState(null, "", "/connect"); });

it("shows the title, both entry routes and the unencrypted notice, without a back button on first run", async () => {
  const { store } = await realHosts({ pair: [] });
  renderWithStore(store, <ConnectPage />);
  expect(screen.getByRole("heading", { name: "连接到你的 Agent" })).toBeVisible();
  expect(screen.getByLabelText("连接码")).toBeVisible();
  // jsdom 不是安全上下文，和 http 打开的网页一样读不了剪贴板，所以没有「粘贴」按钮（长按输入框粘贴）。
  expect(screen.queryByRole("button", { name: "粘贴" })).toBeNull();
  expect(screen.getByText("或手动填写")).toBeVisible();
  expect(screen.getByLabelText("服务器地址")).toBeVisible();
  expect(screen.getByLabelText("配对码")).toBeVisible();
  expect(screen.getByText("连接未加密，只在信任的网络或自己的服务器上使用")).toBeVisible();
  expect(screen.queryByRole("button", { name: "返回" })).toBeNull();
});

it("offers the paste button only where the page may read the clipboard", async () => {
  Object.defineProperty(window, "isSecureContext", { configurable: true, value: true });
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { readText: async () => " actspace://1.2.3.4:4317/K7QD-M2XP " } });
  try {
    const { store } = await realHosts({ pair: [] });
    renderWithStore(store, <ConnectPage />);
    await userEvent.click(screen.getByRole("button", { name: "粘贴" }));
    expect(screen.getByLabelText("连接码")).toHaveValue("actspace://1.2.3.4:4317/K7QD-M2XP");
  } finally { Reflect.deleteProperty(window, "isSecureContext"); Reflect.deleteProperty(navigator, "clipboard"); }
});

it("has a back button once a server exists", async () => {
  const { store } = await realHosts();
  renderWithStore(store, <ConnectPage />);
  expect(screen.getByRole("button", { name: "返回" })).toBeVisible();
});

it("pairs with a connection code and goes to the list", async () => {
  const { store } = await realHosts({ pair: [] });
  renderWithStore(store, <ConnectPage />);
  await userEvent.type(screen.getByLabelText("连接码"), "actspace://a:4317/K7QD-M2XP");
  await userEvent.click(screen.getByRole("button", { name: "连接" }));
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
  expect(store.getState().hosts.map(host => host.hostId)).toEqual(["a"]);
  expect(location.pathname).toBe("/");
});

it("pairs with address and pair code", async () => {
  const { store } = await realHosts({ pair: [] });
  renderWithStore(store, <ConnectPage />);
  await userEvent.type(screen.getByLabelText("服务器地址"), "a:4317");
  await userEvent.type(screen.getByLabelText("配对码"), "k7qd-m2xp");
  await userEvent.click(screen.getByRole("button", { name: "连接" }));
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
  expect(store.getState().hosts).toHaveLength(1);
});

it("tells a malformed connection code from a wrong pair code", async () => {
  const { store } = await realHosts({ pair: [] });
  renderWithStore(store, <ConnectPage />);
  await userEvent.type(screen.getByLabelText("连接码"), "hello");
  await userEvent.click(screen.getByRole("button", { name: "连接" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("这不是连接码，应该像 actspace://1.2.3.4:4317/K7QD-M2XP");
});

it("shows the SSH tunnel code rejection under the connection code field", async () => {
  const { store } = await realHosts({ pair: [] });
  renderWithStore(store, <ConnectPage />);
  await userEvent.type(screen.getByLabelText("连接码"), "actspace+ssh://EV:4317/K7QD-M2XP");
  await userEvent.click(screen.getByRole("button", { name: "连接" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("手机端不能用 SSH 隧道连接码");
  expect(store.getState().hosts).toHaveLength(0);
});

it("shows a wrong pair code under the pair code field", async () => {
  const { store } = await realHosts({ pair: [] });
  renderWithStore(store, <ConnectPage />);
  await userEvent.type(screen.getByLabelText("服务器地址"), "a:4317");
  await userEvent.type(screen.getByLabelText("配对码"), "ZZZZ-ZZZZ");
  await userEvent.click(screen.getByRole("button", { name: "连接" }));
  const alert = await screen.findByRole("alert");
  expect(alert).toHaveTextContent("配对码无效或已过期，请在服务器上运行 actspace-agent pair 重新生成");
  expect(screen.getByLabelText("配对码")).toHaveAttribute("aria-invalid", "true");
});

it("asks for input when everything is empty", async () => {
  const { store } = await realHosts({ pair: [] });
  renderWithStore(store, <ConnectPage />);
  await userEvent.click(screen.getByRole("button", { name: "连接" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("请粘贴连接码");
});
