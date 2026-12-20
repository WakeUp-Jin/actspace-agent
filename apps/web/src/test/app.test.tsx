import { render, screen } from "@testing-library/react";
import { StrictMode } from "react";
import type { MockInstance } from "vitest";
import { App } from "../app/App";
import { HostsStore } from "../connection/hosts-store";
import { fakeHosts } from "./helpers/fake-host";

// 两个真实页面各加一个开关，打开后一渲染就抛错；关着时照常渲染。
const broken = vi.hoisted(() => ({ connect: false, settings: false }));

vi.mock("../pages/connect/ConnectPage", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../pages/connect/ConnectPage")>();
  return {
    ...actual,
    ConnectPage: () => {
      if (broken.connect) throw new Error("connect page exploded");
      return <actual.ConnectPage />;
    },
  };
});

vi.mock("../pages/settings/SettingsPage", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../pages/settings/SettingsPage")>();
  return {
    ...actual,
    SettingsPage: () => {
      if (broken.settings) throw new Error("settings page exploded");
      return <actual.SettingsPage />;
    },
  };
});

const urls = { a: "ws://a:4317/rpc", b: "ws://b:4317/rpc" };
const setup = () => {
  const factory = fakeHosts({ [urls.a]: { hostId: "a", hostName: "甲" }, [urls.b]: { hostId: "b", hostName: "乙" } });
  return { store: new HostsStore({ createSocket: factory.create, storage: localStorage }), factory };
};
beforeEach(() => { localStorage.clear(); history.replaceState(null, "", "/"); });
afterEach(() => { Object.assign(broken, { connect: false, settings: false }); });

it("shows the connect page when no server is saved", () => {
  render(<App store={setup().store} />);
  expect(screen.getByRole("heading", { name: "连接到你的 Agent" })).toBeVisible();
  expect(screen.getByText("连接未加密，只在信任的网络或自己的服务器上使用")).toBeVisible();
  expect(screen.queryByRole("button", { name: "返回" })).toBeNull();
});

it("keeps the store usable after the StrictMode remount", async () => {
  const { store } = setup();
  render(<StrictMode><App store={store} /></StrictMode>);
  await store.pair({ address: "a:4317", code: "K7QD-M2XP" }, "test");
  expect(store.getState().hosts[0]?.status).toBe("ready");
  expect(await screen.findByRole("heading", { name: "会话" })).toBeVisible();
});

it("sends an unknown server session link back to the list", async () => {
  const { store } = setup();
  await store.pair({ address: "a:4317", code: "K7QD-M2XP" }, "test");
  history.replaceState({ app: true }, "", "/h/nope/sessions/s1");
  render(<App store={store} />);
  expect(await screen.findByRole("heading", { name: "会话" })).toBeVisible();
  expect(location.pathname).toBe("/");
});

describe("when a page throws while rendering", () => {
  // 开发构建的 React 会把渲染错误再抛一次，jsdom 当成未捕获异常打到 stderr。这里的错误是预期内的，标成已处理。
  const markHandled = (event: ErrorEvent) => event.preventDefault();
  let errors: MockInstance<typeof console.error>;
  beforeEach(() => {
    window.addEventListener("error", markHandled);
    errors = vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => {
    window.removeEventListener("error", markHandled);
    errors.mockRestore();
  });

  it("shows the crash screen in the chosen theme instead of a blank page, with a way back to the session list", async () => {
    const { store } = setup();
    await store.pair({ address: "a:4317", code: "K7QD-M2XP" }, "test");
    localStorage.setItem("actspace.web.theme", "dark");
    history.replaceState({ app: true }, "", "/settings");
    broken.settings = true;
    render(<App store={store} />);

    expect(screen.getByRole("heading", { name: "界面出错了" })).toBeVisible();
    expect(screen.getByRole("button", { name: "重新加载" })).toBeVisible();
    expect(screen.getByRole("button", { name: "返回会话列表" })).toBeVisible();
    expect(screen.getByText("详情").closest("details")).toHaveTextContent("settings page exploded");
    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(errors.mock.calls.some(([message]) => message === "[app] render failed")).toBe(true);
  });

  it("does not offer the way back on the home page itself", () => {
    broken.connect = true;
    render(<App store={setup().store} />);
    expect(screen.getByRole("heading", { name: "界面出错了" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "返回会话列表" })).toBeNull();
  });
});
