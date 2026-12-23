import { act, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { realHosts, renderWithStore } from "../../test-support";
import { ApprovalSheetHost } from "../ApprovalSheetHost";
import { commandApproval } from "./fixtures";

beforeEach(() => { localStorage.clear(); history.replaceState(null, "", "/"); });
const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });

it("pops up the oldest approval from any server with the server tag and a queue footer", async () => {
  const { store } = await realHosts({ pair: ["a", "b"], approvals: { a: [commandApproval({ requestId: "r1", sessionId: "s1", requestedAt: "2026-12-03T00:00:02.000Z" })], b: [commandApproval({ requestId: "r2", sessionId: "s2", requestedAt: "2026-12-03T00:00:01.000Z" })] } });
  renderWithStore(store, <ApprovalSheetHost />);
  await settle();
  expect(screen.getByText("另一个会话在等你审批")).toBeVisible();
  expect(screen.getByText("家里")).toBeVisible();
  expect(screen.getByText("还有 1 个审批在排队")).toBeVisible();
  expect(screen.getByRole("button", { name: "允许一次" })).toHaveAttribute("data-size", "lg");
});

it("does not pop up for the session that is open", async () => {
  const { store } = await realHosts({ approvals: { a: [commandApproval()] } });
  history.replaceState(null, "", "/h/a/sessions/s1");
  renderWithStore(store, <ApprovalSheetHost />);
  await settle();
  expect(screen.queryByText("另一个会话在等你审批")).toBeNull();
});

it("only shows the result while lingering when the Host removes the request before the RPC resolves", async () => {
  let finish!: () => void;
  const { store } = await realHosts({
    approvals: { a: [commandApproval(), commandApproval({ requestId: "r2", sessionId: "s2" })] },
    a: { extra: request => {
      if (request.method === "approvals.decide") return new Promise<void>(resolve => { finish = resolve; });
    } },
  });
  renderWithStore(store, <ApprovalSheetHost />);
  await userEvent.click(screen.getByRole("button", { name: "拒绝" }));
  act(() => store.approvalDecided("a", "s1", "r1"));
  expect(screen.getByRole("button", { name: "拒绝" })).toBeDisabled();
  expect(screen.getByText("还有 1 个审批在排队")).toBeVisible();
  await act(async () => finish());
  expect(screen.getByText("已拒绝")).toBeVisible();
  expect(screen.queryByRole("button", { name: "拒绝" })).toBeNull();
  expect(screen.queryByRole("button", { name: "允许一次" })).toBeNull();
  expect(screen.getByText("还有 1 个审批在排队")).toBeVisible();
  expect(await screen.findByRole("button", { name: "拒绝" }, { timeout: 2000 })).toBeEnabled();
  expect(screen.queryByText("已拒绝")).toBeNull();
});

it("does not re-open a dismissed sheet when the decision is acknowledged", async () => {
  let finish!: () => void;
  const { store } = await realHosts({
    approvals: { a: [commandApproval()] },
    a: { extra: request => {
      if (request.method === "approvals.decide") return new Promise<void>(resolve => { finish = resolve; });
    } },
  });
  renderWithStore(store, <ApprovalSheetHost />);
  await userEvent.click(screen.getByRole("button", { name: "拒绝" }));
  await userEvent.keyboard("{Escape}");
  expect(screen.queryByRole("dialog")).toBeNull();
  await act(async () => finish());
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("can be dismissed without removing the approval, and shows nothing without approvals", async () => {
  const { store } = await realHosts({ approvals: { a: [commandApproval()] } });
  renderWithStore(store, <ApprovalSheetHost />);
  await settle();
  await userEvent.keyboard("{Escape}");
  await settle();
  expect(screen.queryByText("另一个会话在等你审批")).toBeNull();
  expect(store.getState().pendingApprovals).toHaveLength(1);
});

it("closes the current batch and restores the whole queue in order on a new request", async () => {
  const { store, factory } = await realHosts({ pair: ["a", "b"], approvals: { a: [commandApproval()] } });
  renderWithStore(store, <ApprovalSheetHost />);
  await userEvent.keyboard("{Escape}");
  expect(screen.queryByRole("dialog")).toBeNull();
  const second = commandApproval({ requestId: "r2", sessionId: "s2", requestedAt: "2026-12-03T00:00:01.000Z" });
  act(() => factory.forHost("b")[0].event("sub-b", { kind: "approvals", sessionId: "s2", requests: [second] }));
  expect(await screen.findByText("还有 1 个审批在排队")).toBeVisible();
  expect(screen.getByText("办公室")).toBeVisible();
  await userEvent.keyboard("{Escape}");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(store.getState().pendingApprovals).toHaveLength(2);
  act(() => store.approvalDecided("a", "s1", "r1"));
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("去会话 switches server first, then opens the session", async () => {
  const { store } = await realHosts({ pair: ["a", "b"], approvals: { a: [commandApproval({ sessionId: "s9" })] } });
  store.setActive("b");
  renderWithStore(store, <ApprovalSheetHost />);
  await settle();
  await userEvent.click(screen.getByRole("button", { name: /去会话/ }));
  expect(store.getState().activeHostId).toBe("a");
  expect(location.pathname).toBe("/h/a/sessions/s9");
});
