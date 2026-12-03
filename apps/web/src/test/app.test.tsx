import { render, screen } from "@testing-library/react";
import { StrictMode } from "react";
import { App } from "../app/App";
import { HostsStore } from "../connection/hosts-store";
import { fakeHosts } from "./helpers/fake-host";

const urls = { a: "ws://a:4317/rpc", b: "ws://b:4317/rpc" };
const setup = () => {
  const factory = fakeHosts({ [urls.a]: { hostId: "a", hostName: "甲" }, [urls.b]: { hostId: "b", hostName: "乙" } });
  return { store: new HostsStore({ createSocket: factory.create, storage: localStorage }), factory };
};
beforeEach(() => { localStorage.clear(); history.replaceState(null, "", "/"); });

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
