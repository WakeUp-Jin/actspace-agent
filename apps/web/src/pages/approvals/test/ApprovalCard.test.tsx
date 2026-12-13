import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { fakeClient, fakeConnection, FakeHostsStore, hostsWrapper } from "../../../test/helpers/fake-session";
import { RpcFailure } from "../../../test/helpers/fake-host";
import { ApprovalCard } from "../ApprovalCard";
import { describeApproval, foldCommand } from "../describe-approval";
import { commandApproval } from "./fixtures";

const setup = (handler: (method: string) => unknown = () => ({})) => {
  const client = fakeClient(handler);
  const wrapper = hostsWrapper(new FakeHostsStore(fakeConnection(client)));
  return { client, wrapper };
};

it("describes a command approval with the environment line and folds long commands", () => {
  const view = describeApproval(commandApproval(), "systemctl restart nginx");
  expect(view).toEqual({ kind: "command", what: "运行命令", notes: ["重启 nginx"], detail: "systemctl restart nginx", env: "出沙箱执行" });
  expect(foldCommand("a\nb")).toBeNull();
  const folded = foldCommand(Array.from({ length: 12 }, (_, index) => `l${index}`).join("\n"));
  expect(folded).toEqual({ head: "l0\nl1\nl2\nl3", omitted: 6, tail: "l10\nl11" });
});

it("shows the inline card with host tag, outlined deny, ink allow, and a text grant button", () => {
  const { wrapper } = setup();
  render(<ApprovalCard hostId="h1" hostName="办公室" variant="inline" request={commandApproval()} command="systemctl restart nginx" />, { wrapper });
  expect(screen.getByText("需要你的审批")).toBeVisible();
  expect(screen.getByText("办公室")).toBeVisible();
  expect(screen.getByText("重启 nginx")).toBeVisible();
  expect(screen.getByText("出沙箱执行")).toBeVisible();
  expect(screen.getByRole("button", { name: "拒绝" })).toHaveAttribute("data-tone", "outline");
  expect(screen.getByRole("button", { name: "允许一次" })).toHaveAttribute("data-tone", "ink");
  expect(screen.getByRole("button", { name: "本会话都允许" })).toHaveAttribute("data-tone", "text");
});

it("drops the head row in the sheet variant and enlarges the buttons", () => {
  const { wrapper } = setup();
  render(<ApprovalCard hostId="h1" hostName="办公室" variant="sheet" request={commandApproval()} command="ls" />, { wrapper });
  expect(screen.queryByText("需要你的审批")).toBeNull();
  expect(screen.getByRole("button", { name: "允许一次" })).toHaveAttribute("data-size", "lg");
});

it("hides the session grant button when the host offered no command prefix", () => {
  const { wrapper } = setup();
  render(<ApprovalCard hostId="h1" hostName="a" variant="inline" request={commandApproval({ grantSuggestions: [] })} command="ls" />, { wrapper });
  expect(screen.queryByRole("button", { name: "本会话都允许" })).toBeNull();
});

it("replaces the card with a gray line after a decision and reports it", async () => {
  const { client, wrapper } = setup();
  const onDecided = vi.fn();
  render(<ApprovalCard hostId="h1" hostName="a" variant="inline" request={commandApproval()} command="ls" onDecided={onDecided} />, { wrapper });
  await userEvent.click(screen.getByRole("button", { name: "允许一次" }));
  expect(await screen.findByText("已允许一次")).toBeVisible();
  expect(screen.queryByRole("button", { name: "拒绝" })).toBeNull();
  expect(client.calls.find(call => call.method === "approvals.decide")?.params).toMatchObject({ sessionId: "s1", requestId: "r1", kind: "once" });
  expect(onDecided).toHaveBeenCalledWith("once");
});

it("sends the grant suggestion for 本会话都允许 and says 已允许本会话", async () => {
  const { client, wrapper } = setup();
  render(<ApprovalCard hostId="h1" hostName="a" variant="inline" request={commandApproval()} command="ls" />, { wrapper });
  await userEvent.click(screen.getByRole("button", { name: "本会话都允许" }));
  expect(await screen.findByText("已允许本会话")).toBeVisible();
  expect(client.calls.find(call => call.method === "approvals.decide")?.params).toMatchObject({ kind: "session", suggestionId: "g1" });
});

it("says 已拒绝 after denying", async () => {
  const { wrapper } = setup();
  render(<ApprovalCard hostId="h1" hostName="a" variant="inline" request={commandApproval()} command="ls" />, { wrapper });
  await userEvent.click(screen.getByRole("button", { name: "拒绝" }));
  expect(await screen.findByText("已拒绝")).toBeVisible();
});

it("restores the buttons and shows the reason when deciding fails", async () => {
  const { wrapper } = setup(method => { if (method === "approvals.decide") throw new Error("服务器忙"); return {}; });
  render(<ApprovalCard hostId="h1" hostName="a" variant="inline" request={commandApproval()} command="ls" />, { wrapper });
  await userEvent.click(screen.getByRole("button", { name: "允许一次" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("服务器忙");
  expect(screen.getByRole("button", { name: "允许一次" })).toBeEnabled();
});

it("treats NOT_FOUND as already handled", async () => {
  const { wrapper } = setup(method => { if (method === "approvals.decide") throw new RpcFailure("NOT_FOUND"); return {}; });
  const onStale = vi.fn(async () => undefined);
  render(<ApprovalCard hostId="h1" hostName="a" variant="inline" request={commandApproval()} command="ls" onStale={onStale} />, { wrapper });
  await userEvent.click(screen.getByRole("button", { name: "允许一次" }));
  expect(await screen.findByText("此审批已处理或过期，正在刷新…")).toBeVisible();
});

it("folds a long command behind 查看完整命令", async () => {
  const { wrapper } = setup();
  const command = Array.from({ length: 12 }, (_, index) => `echo ${index}`).join("\n");
  render(<ApprovalCard hostId="h1" hostName="a" variant="inline" request={commandApproval()} command={command} />, { wrapper });
  expect(screen.getByText("… 省略 6 行")).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "查看完整命令" }));
  expect(screen.queryByText(/省略/)).toBeNull();
  expect(screen.getByRole("button", { name: "收起命令" })).toBeVisible();
});

it.each(["inline", "sheet"] as const)("uses a Chinese action in the %s card and keeps only custom reason notes", variant => {
  const { wrapper } = setup();
  const request = commandApproval({ reasons: [
    { code: "x", message: "Allow Bash to run this command once?\nBash command requires approval" },
    { code: "x", message: "Custom policy: ask before deployment\n需要值班人员确认" },
  ] as never });
  render(<ApprovalCard hostId="h1" hostName="办公室" variant={variant} request={request} command="touch /tmp/test" />, { wrapper });
  expect(screen.getByText("运行命令")).toHaveClass("approval-what");
  expect(screen.queryByText(/Allow Bash|Bash command requires approval/)).toBeNull();
  expect(screen.getByText("Custom policy: ask before deployment")).toBeVisible();
  expect(screen.getByText("需要值班人员确认")).toBeVisible();
  expect(screen.getByText("出沙箱执行")).toBeVisible();
});

it.each([
  ["delete", "删除文件", "会删除文件"],
  ["write", "修改文件", ""],
  ["read", "读取文件", ""],
])("describes %s with a Chinese action and a separate path", (access, what, env) => {
  const request = commandApproval({ resources: [{ kind: "file", path: "/w/test.txt", access }] as never, reasons: [
    { code: "x", message: "Allow this file to be deleted once?\ndelete_file is a destructive file operation and requires approval." },
  ] as never });
  expect(describeApproval(request)).toEqual({ kind: access, what, detail: "/w/test.txt", notes: [], env });
});

it("keeps the tool fallback, later custom reasons, and sandbox override", () => {
  const reasons = [{ code: "x", message: "Allow Bash to run this command once?" }, { code: "x", message: "Custom rule" }] as never;
  expect(describeApproval(commandApproval({ resources: [], reasons }))).toMatchObject({ what: "bash", notes: ["Custom rule"] });
  expect(describeApproval(commandApproval({ resources: [{ kind: "process", noSandbox: false }] as never, reasons: [] }), "ls", false)).toMatchObject({ what: "运行命令", notes: [], env: "出沙箱执行" });
});

it("shows the stated purpose of a plain command before the user decides, and still drops generic English sentences", () => {
  const { wrapper } = setup();
  const request = commandApproval({ reasons: [{ code: "x", message: "Allow Bash to run this command once?" }] as never });
  render(<ApprovalCard hostId="h1" hostName="a" variant="inline" request={request} command="printf L5-REVIEW" intent="Emit a review marker to confirm single-call execution" />, { wrapper });
  expect(screen.getByText("Emit a review marker to confirm single-call execution")).toBeVisible();
  expect(screen.queryByText(/Allow Bash/)).toBeNull();
});

it("drops an intent that is only a generic confirmation sentence or repeats a custom reason", () => {
  const { wrapper } = setup();
  const { rerender } = render(<ApprovalCard hostId="h1" hostName="a" variant="inline" request={commandApproval({ reasons: [] })} command="ls" intent="Allow Bash to run this command once?" />, { wrapper });
  expect(document.querySelectorAll(".approval-env")).toHaveLength(1);
  rerender(<ApprovalCard hostId="h1" hostName="a" variant="inline" request={commandApproval({ reasons: [{ code: "x", message: "重启 nginx" }] as never })} command="ls" intent="重启 nginx" />);
  expect(screen.getAllByText("重启 nginx")).toHaveLength(1);
});

it("recovers the purpose together with the command when the page carries neither", async () => {
  const request = commandApproval({ reasons: [{ code: "x", message: "Allow Bash to run this command once?" }] as never });
  const { wrapper } = setup(method => method === "sessions.tool" ? {
    snapshot: { sessionId: "s1" },
    journal: [{ type: "tool/call", data: { callId: "c1", name: "bash", args: { command: "printf L5-REVIEW", intent: "Emit a review marker" } } }],
  } : {});
  render(<ApprovalCard hostId="h1" hostName="a" variant="sheet" request={request} />, { wrapper });
  expect(await screen.findByText("Emit a review marker")).toBeVisible();
  expect(screen.getByText("printf L5-REVIEW")).toBeVisible();
});

it("fetches a missing purpose even though the block already supplied the command, and does not fetch when both are on the page", async () => {
  const request = commandApproval({ reasons: [] });
  const fetched = setup(method => method === "sessions.tool" ? {
    snapshot: { sessionId: "s1" },
    journal: [{ type: "tool/call", data: { callId: "c1", name: "bash", args: { command: "printf L5-REVIEW", intent: "Emit a review marker" } } }],
  } : {});
  render(<ApprovalCard hostId="h1" hostName="a" variant="inline" request={request} command="printf L5-REVIEW" />, { wrapper: fetched.wrapper });
  expect(await screen.findByText("Emit a review marker")).toBeVisible();
  expect(fetched.client.calls.filter(call => call.method === "sessions.tool")).toHaveLength(1);
  expect(screen.getByRole("button", { name: "允许一次" })).toBeEnabled();

  const both = setup();
  render(<ApprovalCard hostId="h1" hostName="a" variant="inline" request={request} command="ls" intent="List files" />, { wrapper: both.wrapper });
  expect(screen.getByText("List files")).toBeVisible();
  expect(both.client.calls.filter(call => call.method === "sessions.tool")).toHaveLength(0);
});

it("keeps the card usable when the purpose cannot be recovered for a command the page already carries", async () => {
  const { client, wrapper } = setup(method => { if (method === "sessions.tool") throw new Error("详情不可用"); return {}; });
  render(<ApprovalCard hostId="h1" hostName="a" variant="inline" request={commandApproval({ reasons: [] })} command="ls" />, { wrapper });
  await vi.waitFor(() => expect(client.calls.some(call => call.method === "sessions.tool")).toBe(true));
  expect(screen.queryByRole("status")).toBeNull();
  expect(screen.getByRole("button", { name: "允许一次" })).toBeEnabled();
});
