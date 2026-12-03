import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { navigate } from "../../../app/router";
import { realHosts, renderWithStore } from "../../test-support";
import { ServerSwitchSheet } from "../ServerSwitchSheet";

beforeEach(() => { localStorage.clear(); history.replaceState(null, "", "/settings"); });

it("lists every server, switches to another one and closes", async () => {
  const { store } = await realHosts({ pair: ["a", "b"] });
  store.setActive("a");
  const onOpenChange = vi.fn();
  renderWithStore(store, <ServerSwitchSheet open onOpenChange={onOpenChange} />);
  expect(screen.getByText("办公室")).toBeVisible();
  await userEvent.click(screen.getByText("家里"));
  expect(store.getState().activeHostId).toBe("b");
  expect(onOpenChange).toHaveBeenCalledWith(false);
  expect(location.pathname).toBe("/");
});

it("opens settings from 管理 and the connect page from 添加服务器", async () => {
  const { store } = await realHosts();
  const onOpenChange = vi.fn();
  renderWithStore(store, <ServerSwitchSheet open onOpenChange={onOpenChange} />);
  await userEvent.click(screen.getByText("添加服务器"));
  expect(location.pathname).toBe("/connect");
  navigate({ name: "home" });
  await userEvent.click(screen.getByRole("button", { name: "管理" }));
  expect(location.pathname).toBe("/settings");
});
