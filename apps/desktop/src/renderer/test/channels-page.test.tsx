import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";
import { SourceAccountsPage } from "../components/settings/source-accounts/SourceAccountsPage";
import { setupBridge } from "./helpers/bridge";

afterEach(() => cleanup());

const groupOf = (title: string) => screen.getByText(title).closest("section") as HTMLElement;

describe("设置 › 来源账号", () => {
  it("按来源分组列出账号，已设置密钥的带标签，页面里没有密钥明文", async () => {
    setupBridge({}, "space");
    render(<SourceAccountsPage />);
    expect(await screen.findByText("ActSpace 机器人")).toBeInTheDocument();
    expect(screen.getByText("个人令牌")).toBeInTheDocument();
    expect(screen.getAllByText("已设置").length).toBeGreaterThan(0);
    expect(screen.getAllByText("密钥只能填，不能看").length).toBeGreaterThan(0);
    // 定时、webhook 没有账号字段，不出现在这里。
    expect(screen.queryByText("通用 webhook")).toBeNull();
    expect(document.body.textContent).not.toMatch(/sk-|secret_value/);
  });

  it("添加账号：表单按字段表生成，缺必填项时写「先填…」，填好后出现在列表里", async () => {
    setupBridge({}, "space");
    const user = userEvent.setup();
    render(<SourceAccountsPage />);
    await screen.findByText("ActSpace 机器人");
    await user.click(within(groupOf("飞书")).getByRole("button", { name: "添加" }));
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "保存" }));
    expect(await within(dialog).findByText(/先给这个账号起个名字/)).toBeInTheDocument();
    await user.type(within(dialog).getByLabelText(/名字/), "运营机器人");
    await user.click(within(dialog).getByRole("button", { name: "保存" }));
    expect(await within(dialog).findByText(/先填「App ID」/)).toBeInTheDocument();
    await user.type(within(dialog).getByLabelText(/App ID/), "cli_new");
    await user.type(within(dialog).getByLabelText(/App Secret/), "s3cr3t");
    await user.click(within(dialog).getByRole("button", { name: "保存" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(await screen.findByText("运营机器人")).toBeInTheDocument();
  });

  it("删除被订阅在用的账号：后端的拒绝原因红字写在确认框里，账号还在", async () => {
    setupBridge({}, "space");
    const user = userEvent.setup();
    render(<SourceAccountsPage />);
    await screen.findByText("个人令牌");
    await user.click(within(groupOf("GitHub")).getByRole("button", { name: "删除" }));
    const dialog = await screen.findByRole("alertdialog");
    await user.click(within(dialog).getByRole("button", { name: "删除" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("还有 1 条订阅在用这个账号");
    await user.click(within(dialog).getByRole("button", { name: "取消" }));
    expect(screen.getByText("个人令牌")).toBeInTheDocument();
  });

  it("读取失败：写原因并给重试", async () => {
    setupBridge({ "subscriptions.sources": () => Promise.resolve({ ok: false, code: "INTERNAL", message: "来源目录读不到。" }) }, "space");
    render(<SourceAccountsPage />);
    expect(await screen.findByRole("alert")).toHaveTextContent("来源目录读不到");
    expect(screen.getByRole("button", { name: "重试" })).toBeInTheDocument();
  });
});
