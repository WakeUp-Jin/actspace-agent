import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { commandApproval } from "../../approvals/test/fixtures";
import { fakeClient, fakeConnection, FakeHostsStore, hostsWrapper, observeResult } from "../../../test/helpers/fake-session";
import { RpcFailure } from "../../../test/helpers/fake-host";
import { resetUnreadCache } from "../../../sessions/unread-store";
import { SessionDetail } from "../SessionDetail";

beforeEach(() => {
  history.replaceState({ app: true }, "", "/h/h1/sessions/s1");
  Object.defineProperty(window, "matchMedia", { configurable: true, value: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) });
});

const mount = (observe: unknown, extra: (method: string) => unknown = () => null) => {
  const client = fakeClient(method => method === "sessions.observe" ? (typeof observe === "function" ? observe() : observe) : extra(method));
  const connection = fakeConnection(client);
  const store = new FakeHostsStore(connection);
  render(<SessionDetail hostId="h1" sessionId="s1" />, { wrapper: hostsWrapper(store) });
  return { client, connection };
};

it("uses the remaining visual viewport for the dock and menu when the keyboard opens", async () => {
  const viewport = Object.assign(new EventTarget(), { height: window.innerHeight, offsetTop: 0 });
  vi.stubGlobal("visualViewport", viewport);
  try {
    mount(observeResult("s1"));
    const dock = (await screen.findByLabelText("消息")).closest<HTMLElement>(".dock")!;
    viewport.height = 390;
    viewport.offsetTop = 16;
    act(() => { viewport.dispatchEvent(new Event("resize")); });
    expect(dock.style.getPropertyValue("--dock-viewport")).toBe("390px");
    expect(dock.style.transform).toBe(`translateY(-${window.innerHeight - 406}px)`);
    viewport.height = window.innerHeight;
    viewport.offsetTop = 0;
    act(() => { viewport.dispatchEvent(new Event("scroll")); });
    expect(dock.style.getPropertyValue("--dock-viewport")).toBe(`${window.innerHeight}px`);
  } finally { vi.unstubAllGlobals(); }
});

it("shows the title, a status line with the server name, and a back button", async () => {
  mount(observeResult("s1", { title: "整理发票" }));
  expect(await screen.findByText("整理发票")).toBeVisible();
  const status = screen.getByText("空闲");
  expect(status).toBeVisible();
  expect(status).toHaveClass("shrink-0", "whitespace-nowrap");
  const hostName = screen.getByText("h1");
  expect(hostName).toBeVisible();
  expect(hostName).toHaveClass("truncate");
  await userEvent.click(screen.getByRole("button", { name: "返回会话列表" }));
  expect(location.pathname).toBe("/");
});

it("shows 等你审批 in amber with an inline approval card that stays as a gray line once decided", async () => {
  const request = commandApproval({ callId: "no-such-tool" });
  const { connection } = mount(observeResult("s1", { approvals: [request] }), method => (method === "approvals.decide" ? {} : null));
  expect(await screen.findByText("需要你的审批")).toBeVisible();
  expect(screen.getByText("等你审批")).toHaveClass("text-on-warning");
  expect(screen.getByLabelText("消息")).toHaveAttribute("placeholder", "等待审批…");
  await userEvent.click(screen.getByRole("button", { name: "拒绝" }));
  // 审批从待审批里消失后，对话里仍保留一行「已拒绝」
  act(() => { connection.events.accept({ subscriptionId: "sub-1", epoch: "e1", generation: 1, sourceHostId: "h1", sourceEpoch: "e1", cursor: 2, value: { kind: "approvals", sessionId: "s1", requests: [] } }); });
  await waitFor(() => expect(screen.queryByText("需要你的审批")).toBeNull());
  expect(screen.getByText("已拒绝")).toBeVisible();
  expect(screen.getByLabelText("消息")).toHaveAttribute("placeholder", "告诉 Agent 应该怎么做…");
  expect(screen.getByLabelText("消息")).toHaveFocus();
});

it("goes back to the list when the session does not exist", async () => {
  mount(() => { throw new RpcFailure("NOT_FOUND"); });
  await waitFor(() => expect(location.pathname).toBe("/"));
});

it("marks the session as seen so it is not unread after leaving", async () => {
  localStorage.clear();
  resetUnreadCache();
  mount(observeResult("s1"));
  await screen.findByText("测试会话");
  await waitFor(() => expect(JSON.parse(localStorage.getItem("actspace.web.seen") ?? "{}")[JSON.stringify(["h1", "s1"])]).toBeTruthy());
});
