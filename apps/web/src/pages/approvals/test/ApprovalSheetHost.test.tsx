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

it("can be dismissed without removing the approval, and shows nothing without approvals", async () => {
  const { store } = await realHosts({ approvals: { a: [commandApproval()] } });
  renderWithStore(store, <ApprovalSheetHost />);
  await settle();
  await userEvent.keyboard("{Escape}");
  await settle();
  expect(screen.queryByText("另一个会话在等你审批")).toBeNull();
  expect(store.getState().pendingApprovals).toHaveLength(1);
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
