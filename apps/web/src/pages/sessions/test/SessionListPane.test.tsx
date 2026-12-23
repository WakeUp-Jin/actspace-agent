import { act, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { realHosts, renderWithStore } from "../../test-support";
import { SessionListPane } from "../SessionListPane";

beforeEach(() => { history.replaceState(null, "", "/"); });

it("keeps unsent new instructions on their own server", async () => {
  const { store } = await realHosts({ pair: ["a", "b"] });
  renderWithStore(store, <SessionListPane selectedSessionId={null} />);
  const input = () => screen.getByLabelText("新指令");
  await userEvent.type(input(), "仅发给家里");
  act(() => store.setActive("a"));
  expect(input()).toHaveValue("");
  expect(screen.getByRole("button", { name: "发送" })).toBeDisabled();
  await userEvent.type(input(), "仅发给办公室");
  act(() => store.setActive("b"));
  expect(input()).toHaveValue("仅发给家里");
});

it("does not restore a removed device's draft after pairing again", async () => {
  const { store } = await realHosts({ pair: ["a", "b"] });
  renderWithStore(store, <SessionListPane selectedSessionId={null} />);
  await userEvent.type(screen.getByLabelText("新指令"), "旧设备");
  act(() => store.remove("b"));
  await act(async () => { await store.pair({ address: "b:4317", code: "K7QD-M2XP" }, "新设备"); });
  expect(store.getState().activeHostId).toBe("b");
  expect(screen.getByLabelText("新指令")).toHaveValue("");
});

it("does not jump back or clear another server's draft when creation finishes late", async () => {
  let finish!: () => void;
  const { store, factory } = await realHosts({ pair: ["a", "b"], b: { extra: request => {
    if (request.method === "sessions.create") return { sessionId: "s1", historyGeneration: 0 };
    if (request.method === "tasks.submit") return new Promise<void>(resolve => { finish = resolve; });
  } } });
  renderWithStore(store, <SessionListPane selectedSessionId={null} />);
  await userEvent.type(screen.getByLabelText("新指令"), "交给家里");
  await userEvent.click(screen.getByRole("button", { name: "发送" }));
  await waitFor(() => expect(finish).toBeDefined());
  act(() => store.setActive("a"));
  expect(screen.getByLabelText("新指令")).toBeEnabled();
  await userEvent.type(screen.getByLabelText("新指令"), "办公室草稿");
  await act(async () => finish());
  expect(location.pathname).toBe("/");
  expect(screen.getByLabelText("新指令")).toHaveValue("办公室草稿");
  expect(factory.forHost("a")[0].sent.some(request => request.method === "tasks.submit")).toBe(false);
  act(() => store.setActive("b"));
  expect(screen.getByLabelText("新指令")).toHaveValue("");
});
