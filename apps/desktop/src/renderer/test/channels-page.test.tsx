import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChannelInput, ChannelView } from "@actspace/shared";
import { ChannelsPage } from "../components/settings/channels/ChannelsPage";
import { SettingsSaveNoticeProvider } from "../components/settings/SettingsPrimitives";
import { setupBridge } from "./helpers/bridge";

afterEach(() => cleanup());

const NONE = { "subscriptions.listChannels": async () => ({ ok: true as const, value: [] as ChannelView[] }) };

const renderPage = (props: React.ComponentProps<typeof ChannelsPage> = {}) => render(<SettingsSaveNoticeProvider><ChannelsPage {...props} /></SettingsSaveNoticeProvider>);

/** 打开某个来源的接入页。 */
async function openConnect(user: ReturnType<typeof userEvent.setup>, label: string) {
  renderPage();
  await user.click(await screen.findByRole("button", { name: `接入${label}` }));
  return screen.findByRole("form", { name: `接入${label}` });
}

const advancedToggle = () => screen.getByRole("button", { name: "高级设置" });

describe("设置 › 渠道：列表", () => {
  it("停在渠道列表时能看到断线与重连，隐藏后没有后台读取", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(false);
    try {
      const channel: ChannelView = {
        id: "a", name: "收件", kind: "feishu", config: {}, hasSecret: true, spaceId: "spc_site", routes: {},
        filter: {}, replyAllowed: false, createdAt: "today", updatedAt: "today", status: { state: "connected" },
      };
      let status = channel.status;
      const read = vi.fn(async () => ({ ok: true as const, value: [{ ...channel, status }] }));
      setupBridge({ "subscriptions.listChannels": read }, "space");
      const view = renderPage();
      expect(await screen.findByText("已连接")).toBeInTheDocument();
      const tick = () => act(() => vi.advanceTimersByTimeAsync(10_000));
      status = { state: "error", reason: "连接已断开" };
      await tick();
      expect(screen.getByRole("alert")).toHaveTextContent("连接已断开");
      status = { state: "error", reason: "正在重连" };
      await tick();
      expect(screen.getByRole("alert")).toHaveTextContent("正在重连");
      hidden.mockReturnValue(true);
      status = { state: "connected" };
      await tick();
      expect(read).toHaveBeenCalledTimes(3);
      hidden.mockReturnValue(false);
      await tick();
      expect(screen.getByText("已连接")).toBeInTheDocument();
      expect(screen.queryByRole("alert")).toBeNull();
      view.unmount();
      await tick();
      expect(read).toHaveBeenCalledTimes(4);
    } finally { hidden.mockRestore(); vi.useRealTimers(); }
  });

  it("读取还没返回时不堆请求，编辑时忽略旧结果，取消后重新读", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(false);
    try {
      const user = userEvent.setup();
      let finish!: () => void;
      const pending = new Promise<void>(resolve => { finish = resolve; });
      const read = vi.fn(async () => ({ ok: true as const, value: [] as ChannelView[] }));
      read.mockImplementationOnce(async () => ({
        ok: true, value: [{ id: "b", name: "项目", kind: "github", config: { login: "qa" }, hasSecret: true, spaceId: "spc_site",
          routes: {}, filter: {}, replyAllowed: false, createdAt: "today", updatedAt: "today", status: { state: "connected" } }],
      }));
      read.mockImplementationOnce(async () => { await pending; return { ok: true, value: [] }; });
      setupBridge({ "subscriptions.listChannels": read }, "space");
      renderPage();
      const edit = await screen.findByRole("button", { name: "编辑「项目」" });
      await act(() => vi.advanceTimersByTimeAsync(30_000));
      expect(read).toHaveBeenCalledTimes(2);
      await user.click(edit);
      await act(async () => { finish(); await pending; });
      await act(() => vi.advanceTimersByTimeAsync(30_000));
      expect(read).toHaveBeenCalledTimes(2);
      expect(screen.getByRole("form", { name: "编辑GitHub" })).toBeInTheDocument();
      await user.click(screen.getByRole("button", { name: "取消" }));
      expect(await screen.findByRole("button", { name: "接入GitHub" })).toBeInTheDocument();
      expect(read).toHaveBeenCalledTimes(3);
    } finally { hidden.mockRestore(); vi.useRealTimers(); }
  });

  it("一个都没接入时，飞书、邮件、GitHub 各一行「接入」，只有名字和「接入」；定时和 Webhook 不在这里", async () => {
    setupBridge(NONE, "space");
    renderPage();
    expect(await screen.findAllByText("接入")).toHaveLength(3);
    expect(screen.queryByText("机器人收到的私聊和群里 @ 它的消息")).toBeNull();
    expect(screen.queryByText("白名单里的人发来的邮件")).toBeNull();
    expect(screen.queryByText("仓库里的 PR、评论和审阅")).toBeNull();
    expect(screen.queryByText("通用 webhook")).toBeNull();
    expect(screen.queryByText("定时")).toBeNull();
    expect(screen.queryByText(/外面的人通过这些渠道找你/)).toBeNull();
    expect(screen.getByText("定时和 Webhook 是某个 Space 自己的事，在那个 Space 的「设置 › 订阅」里建。")).toBeInTheDocument();
  });

  it("已接入的行：名字加状态标签，第二行「送到 X · 另有 N 个群单独指定 · 不回复」，出错时红字写原因，那一种不再有「接入」行", async () => {
    setupBridge({}, "space");
    renderPage();
    expect(await screen.findByText("ActSpace 机器人")).toBeInTheDocument();
    expect(screen.getByText("送到 结算页改版 · 另有 1 个群单独指定")).toBeInTheDocument();
    expect(screen.getByText("GitHub · wakeup")).toBeInTheDocument();
    expect(screen.getByText("令牌已过期，换一个新的就好")).toHaveAttribute("role", "alert");
    expect(screen.getByText("送到 结算页改版 · 不回复")).toBeInTheDocument();
    expect(screen.getAllByText("已连接")).toHaveLength(2);
    expect(screen.getByText("出错")).toBeInTheDocument();
    expect(screen.queryByText("接入")).toBeNull();
    expect(screen.getAllByRole("button", { name: /^编辑「/ })).toHaveLength(3);
  });

  it("还没选 Space、Space 已归档的渠道各有自己的状态标签", async () => {
    const base = { config: {}, hasSecret: true, routes: {}, filter: {}, replyAllowed: true, createdAt: "2026-12-01T00:00:00Z", updatedAt: "2026-12-01T00:00:00Z" };
    const channels: ChannelView[] = [
      { ...base, id: "a", kind: "feishu", name: "飞书 · a", status: { state: "idle" } },
      { ...base, id: "b", kind: "github", name: "GitHub · b", spaceId: "spc_legacy", status: { state: "space-archived" } },
    ];
    setupBridge({ "subscriptions.listChannels": async () => ({ ok: true as const, value: channels }) }, "space");
    renderPage();
    expect(await screen.findByText("还没选 Space")).toBeInTheDocument();
    expect(screen.getByText("还没选消息送到哪个 Space")).toBeInTheDocument();
    expect(screen.getByText("Space 已归档")).toBeInTheDocument();
    expect(screen.getByText("送到 旧版结算页")).toBeInTheDocument();
  });

  it("读取失败：写原因并给重试", async () => {
    setupBridge({ "subscriptions.sources": () => Promise.resolve({ ok: false, code: "INTERNAL", message: "来源目录读不到。" }) }, "space");
    renderPage();
    expect(await screen.findByRole("alert")).toHaveTextContent("来源目录读不到");
    expect(screen.getByRole("button", { name: "重试" })).toBeInTheDocument();
  });

  it("带着渠道 id 进来：直接打开它的编辑页，入口只消费一次", async () => {
    setupBridge({}, "space");
    const handled = vi.fn();
    renderPage({ entry: { channelId: "ac3", spaceId: "spc_site" }, onEntryHandled: handled });
    expect(await screen.findByRole("form", { name: "编辑邮件" })).toBeInTheDocument();
    expect(screen.getByDisplayValue("support@shop.example")).toBeInTheDocument();
    expect(handled).toHaveBeenCalledTimes(1);
  });

  it("带着 Space 进来：回到列表后新接入默认选那个 Space", async () => {
    const user = userEvent.setup();
    setupBridge(NONE, "space");
    renderPage({ entry: { spaceId: "spc_site" }, onEntryHandled: vi.fn() });
    await user.click(await screen.findByRole("button", { name: "接入飞书" }));
    expect(await screen.findByRole("combobox", { name: "消息送到" })).toHaveTextContent("官网活动页");
  });
});

describe("设置 › 渠道：接入页", () => {
  it("默认只露出必填字段、「消息送到」和收起的高级设置；说明和帮助链接按飞书写", async () => {
    const user = userEvent.setup();
    setupBridge(NONE, "space");
    const form = await openConnect(user, "飞书");
    expect(screen.getByRole("heading", { name: "接入飞书" })).toBeInTheDocument();
    expect(screen.getByText("在飞书开放平台建一个应用、打开机器人能力，把凭据填到这里。")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /怎么建应用/ })).toHaveAttribute("target", "_blank");
    expect(within(form).getByLabelText(/App ID/)).toBeInTheDocument();
    expect(within(form).getByLabelText(/App Secret/)).toHaveAttribute("placeholder", "填进去之后只能覆盖，不能看");
    expect(within(form).getByRole("combobox", { name: "消息送到" })).toBeInTheDocument();
    expect(screen.getByText("私聊和没单独指定的群，都进这个 Space。")).toBeInTheDocument();
    expect(advancedToggle()).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("switch", { name: "允许回复" })).toBeNull();
    expect(screen.queryByText("按群指定")).toBeNull();
    expect(screen.queryByLabelText("名字")).toBeNull();
  });

  it("打开时不报红；没填凭据点「保存」才出红字，之后跟着输入变；填好后可以保存", async () => {
    const user = userEvent.setup();
    setupBridge(NONE, "space");
    const form = await openConnect(user, "飞书");
    expect(screen.queryByTestId("form-problem")).toBeNull();
    expect(within(form).getByRole("button", { name: "保存" })).toBeEnabled();
    await user.click(within(form).getByRole("button", { name: "保存" }));
    expect(screen.getByTestId("form-problem")).toHaveTextContent("先填 App ID");
    await user.type(within(form).getByLabelText(/App ID/), "cli_a5f2b6c7");
    expect(screen.getByTestId("form-problem")).toHaveTextContent("先填 App Secret");
    await user.type(within(form).getByLabelText(/App Secret/), "s3cr3t");
    expect(screen.queryByTestId("form-problem")).toBeNull();
    expect(within(form).getByRole("button", { name: "保存" })).toBeEnabled();
  });

  it("检查前就知道不行：红字写还没填什么，不发请求", async () => {
    const user = userEvent.setup();
    const test = vi.fn();
    setupBridge({ ...NONE, "subscriptions.test": test }, "space");
    const form = await openConnect(user, "飞书");
    await user.click(within(form).getByRole("button", { name: "检查连接" }));
    expect(screen.getByTestId("test-result")).toHaveTextContent("还没填 App ID 和 App Secret，没法检查");
    expect(test).not.toHaveBeenCalled();
  });

  it("检查连接成功：绿字用后端的话，高级设置自动展开并列出机器人所在的群", async () => {
    const user = userEvent.setup();
    setupBridge(NONE, "space");
    const form = await openConnect(user, "飞书");
    await user.type(within(form).getByLabelText(/App ID/), "cli_a5f2b6c7");
    await user.type(within(form).getByLabelText(/App Secret/), "s3cr3t");
    expect(screen.queryByText(/填好 App ID 和 App Secret/)).toBeNull();
    await user.click(within(form).getByRole("button", { name: "检查连接" }));
    expect(await screen.findByText("连接正常，机器人「ActSpace 助手」在 3 个群里")).toBeInTheDocument();
    expect(advancedToggle()).toHaveAttribute("aria-expanded", "true");
    expect(await screen.findByText("产品讨论群")).toBeInTheDocument();
    expect(screen.getByText("客服值班")).toBeInTheDocument();
    expect(screen.getByText("前端小分队")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "刷新" })).toBeInTheDocument();
    expect(screen.getByText("某个群的消息送到别的 Space。一条消息只进一个 Space，不会两边都回。")).toBeInTheDocument();
    expect(screen.getByRole("switch", { name: "允许回复" })).toHaveAttribute("aria-checked", "true");
    expect(screen.queryByText("协调 Agent 可以在私聊和群里回复收到的消息。")).toBeNull();
  });

  it("连接检查展开高级设置后，结果与操作仍可见", async () => {
    const user = userEvent.setup();
    setupBridge(NONE, "space");
    const form = await openConnect(user, "飞书");
    await user.type(within(form).getByLabelText(/App ID/), "cli_demo");
    await user.type(within(form).getByLabelText(/App Secret/), "example");
    const footer = within(form).getByRole("button", { name: "检查连接" }).closest("footer")!;
    const scroll = vi.spyOn(footer, "scrollIntoView");
    await user.click(within(form).getByRole("button", { name: "检查连接" }));
    expect(await screen.findByText("产品讨论群")).toBeInTheDocument();
    expect(scroll).toHaveBeenCalledWith({ block: "nearest" });
  });

  it("检查过程中修改配置，旧的连接结果不再覆盖当前表单", async () => {
    const user = userEvent.setup();
    let finish!: () => void;
    const pending = new Promise<void>(resolve => { finish = resolve; });
    const test = vi.fn(async () => { await pending; return { ok: true as const, value: { ok: true, message: "旧配置连接成功" } }; });
    setupBridge({ ...NONE, "subscriptions.test": test }, "space");
    const form = await openConnect(user, "飞书");
    const account = within(form).getByLabelText(/App ID/);
    await user.type(account, "cli_one");
    await user.type(within(form).getByLabelText(/App Secret/), "example");
    await user.click(within(form).getByRole("button", { name: "检查连接" }));
    expect(test).toHaveBeenCalledTimes(1);
    await user.type(account, "_changed");
    finish();
    await waitFor(() => expect(within(form).getByRole("button", { name: "检查连接" })).toBeEnabled());
    expect(screen.queryByText("旧配置连接成功")).toBeNull();
    expect(advancedToggle()).toHaveAttribute("aria-expanded", "false");
  });

  it("检查前手动展开高级设置：群列表还没取，写提示；名字的占位是自动名字", async () => {
    const user = userEvent.setup();
    setupBridge(NONE, "space");
    const form = await openConnect(user, "飞书");
    await user.click(advancedToggle());
    expect(screen.getByText("填好 App ID 和 App Secret、点「检查连接」后，这里列出机器人所在的群。")).toBeInTheDocument();
    const name = within(form).getByLabelText("名字");
    expect(name).toHaveAttribute("placeholder", "飞书");
    await user.type(within(form).getByLabelText(/App ID/), "cli_a5f2b6c7d8");
    expect(name).toHaveAttribute("placeholder", "飞书 · cli_a5f2");
    expect(screen.queryByText(/在渠道列表和 Space 里显示/)).toBeNull();
  });

  it("检查失败：红字写「连不上：原因」；没权限列群时写飞书开放平台怎么开", async () => {
    const user = userEvent.setup();
    setupBridge(NONE, "space");
    const form = await openConnect(user, "飞书");
    await user.type(within(form).getByLabelText(/App ID/), "cli_x");
    await user.type(within(form).getByLabelText(/App Secret/), "bad");
    await user.click(within(form).getByRole("button", { name: "检查连接" }));
    expect(await screen.findByText("连不上：凭据被对方拒绝（401）。")).toBeInTheDocument();
    expect(advancedToggle()).toHaveAttribute("aria-expanded", "false");
    await user.click(advancedToggle());
    await user.click(screen.getByRole("button", { name: "刷新" }));
    expect(await screen.findByText(/获取群组信息/)).toBeInTheDocument();
  });

  it("按群指定：下拉第一项「跟默认走」，选了别的 Space 就随表单一起保存；保存后回到列表并提示「已接入飞书」", async () => {
    const user = userEvent.setup();
    const saved = vi.fn(async (input: ChannelInput) => ({ ok: true as const, value: { ...input, id: "ac9", name: "飞书 · cli_a5f2", hasSecret: true, routes: input.routes ?? {}, filter: input.filter ?? {}, replyAllowed: true, createdAt: "", updatedAt: "", status: { state: "connected" as const } } }));
    setupBridge({ ...NONE, "subscriptions.saveChannel": saved }, "space");
    const form = await openConnect(user, "飞书");
    await user.type(within(form).getByLabelText(/App ID/), "cli_a5f2b6c7");
    await user.type(within(form).getByLabelText(/App Secret/), "s3cr3t");
    await user.click(within(form).getByRole("button", { name: "检查连接" }));
    const row = (await screen.findByText("客服值班")).closest("div[class*='items-center']") as HTMLElement;
    await user.click(within(row.parentElement as HTMLElement).getByRole("combobox", { name: "客服值班 送到" }));
    expect(screen.getByRole("option", { name: "跟默认走" })).toBeInTheDocument();
    await user.click(screen.getByRole("option", { name: "官网活动页" }));
    await user.click(within(form).getByRole("button", { name: "保存" }));
    await waitFor(() => expect(saved).toHaveBeenCalled());
    expect(saved.mock.calls[0]![0]).toMatchObject({
      kind: "feishu", config: { appId: "cli_a5f2b6c7" }, secret: "s3cr3t", spaceId: "spc_checkout", routes: { oc_93c2: "spc_site" }, filter: { senders: [] }, replyAllowed: true,
    });
    expect(saved.mock.calls[0]![0]).not.toHaveProperty("name");
    expect(await screen.findByText("已接入飞书")).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole("form")).toBeNull());
  });

  it("检查和保存都失败时只显示最近一次的结果，重新检查能清掉保存错误", async () => {
    const user = userEvent.setup();
    const message = "轮询间隔至少为 60 秒。";
    setupBridge({
      "subscriptions.test": async () => ({ ok: true as const, value: { ok: false, message } }),
      "subscriptions.saveChannel": async () => ({ ok: false as const, code: "INVALID_ARGUMENT" as const, message }),
    }, "space");
    renderPage();
    await user.click(await screen.findByRole("button", { name: "编辑「GitHub · wakeup」" }));
    const form = within(await screen.findByRole("form", { name: "编辑GitHub" }));
    const check = form.getByRole("button", { name: "检查连接" });
    await user.click(check);
    expect(await form.findByText(`连不上：${message}`)).toBeInTheDocument();
    await user.click(form.getByRole("button", { name: "保存" }));
    expect(await form.findByText(message)).toBeInTheDocument();
    expect(form.getAllByText(/轮询间隔至少/)).toHaveLength(1);
    await user.click(check);
    expect(await form.findByText(`连不上：${message}`)).toBeInTheDocument();
    expect(form.getAllByText(/轮询间隔至少/)).toHaveLength(1);
  });

  it("保存失败：红字写原因，不离开表单", async () => {
    const user = userEvent.setup();
    setupBridge({ ...NONE, "subscriptions.saveChannel": async () => ({ ok: false as const, code: "INVALID_ARGUMENT" as const, message: "这个 Space 已经归档了。" }) }, "space");
    const form = await openConnect(user, "飞书");
    await user.type(within(form).getByLabelText(/App ID/), "cli_x");
    await user.type(within(form).getByLabelText(/App Secret/), "s");
    await user.click(within(form).getByRole("button", { name: "保存" }));
    expect(await within(form).findByText("这个 Space 已经归档了。")).toBeInTheDocument();
    expect(within(form).getByRole("button", { name: "保存" })).toBeEnabled();
  });

  it("「消息送到」只列没归档的 Space", async () => {
    const user = userEvent.setup();
    setupBridge(NONE, "space");
    const form = await openConnect(user, "飞书");
    await user.click(within(form).getByRole("combobox", { name: "消息送到" }));
    expect(screen.getByRole("option", { name: "结算页改版" })).toBeInTheDocument();
    expect(screen.getByRole("option", { name: "官网活动页" })).toBeInTheDocument();
    expect(screen.queryByRole("option", { name: "旧版结算页" })).toBeNull();
  });

  it("邮件：填 @qq.com 后服务器自动预填，手动改过的字段不被覆盖；邮件没有分流，也没有「消息送到」提示", async () => {
    const user = userEvent.setup();
    setupBridge(NONE, "space");
    const form = await openConnect(user, "邮件");
    // 外面只有邮箱地址、授权码、发信人白名单。
    expect(within(form).getByLabelText(/邮箱地址/)).toBeInTheDocument();
    expect(within(form).getByLabelText(/授权码/)).toBeInTheDocument();
    expect(within(form).getByLabelText(/发信人白名单/)).toBeInTheDocument();
    expect(within(form).queryByLabelText(/IMAP 服务器/)).toBeNull();
    await user.type(within(form).getByLabelText(/邮箱地址/), "me@qq.com");
    await user.click(advancedToggle());
    expect(within(form).getByLabelText(/IMAP 服务器/)).toHaveValue("imap.qq.com");
    expect(within(form).getByLabelText(/SMTP 服务器/)).toHaveValue("smtp.qq.com");
    expect(screen.getByText("按 qq.com 自动填好了，一般不用改。")).toBeInTheDocument();
    expect(screen.queryByText("按邮箱指定")).toBeNull();
    expect(screen.queryByText(/按.*指定/)).toBeNull();
    await user.clear(within(form).getByLabelText(/IMAP 服务器/));
    await user.type(within(form).getByLabelText(/IMAP 服务器/), "mail.mine.com");
    const address = within(form).getByLabelText(/邮箱地址/);
    await user.clear(address);
    await user.type(address, "me@163.com");
    expect(within(form).getByLabelText(/IMAP 服务器/)).toHaveValue("mail.mine.com");
    expect(within(form).getByLabelText(/SMTP 服务器/)).toHaveValue("smtp.163.com");
    expect(screen.queryByText("协调 Agent 可以回复邮件。")).toBeNull();
  });

  it("邮件没认出后缀：地址填完离开输入框时高级设置自动展开，并写「没认出这个邮箱，填一下服务器。」", async () => {
    const user = userEvent.setup();
    setupBridge(NONE, "space");
    const form = await openConnect(user, "邮件");
    await user.type(within(form).getByLabelText(/邮箱地址/), "me@corp.example");
    expect(advancedToggle()).toHaveAttribute("aria-expanded", "false");
    await user.tab();
    expect(advancedToggle()).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("没认出这个邮箱，填一下服务器。")).toBeInTheDocument();
    expect(within(form).getByLabelText(/IMAP 服务器/)).toHaveValue("");
    await user.type(within(form).getByLabelText(/IMAP 服务器/), "imap.example.test");
    await user.type(within(form).getByLabelText(/SMTP 服务器/), "smtp.example.test");
    expect(screen.queryByText(/填一下服务器/)).toBeNull();
    await user.click(advancedToggle());
    await user.click(within(form).getByLabelText(/邮箱地址/));
    await user.tab();
    expect(advancedToggle()).toHaveAttribute("aria-expanded", "false");
  });

  it("GitHub：按仓库指定列的是上面填的仓库", async () => {
    const user = userEvent.setup();
    setupBridge(NONE, "space");
    const form = await openConnect(user, "GitHub");
    expect(screen.getByText("没单独指定的仓库，都进这个 Space。")).toBeInTheDocument();
    await user.click(advancedToggle());
    expect(screen.getByText("先在上面填仓库，这里就能给每个仓库指定 Space。")).toBeInTheDocument();
    await user.type(within(form).getByLabelText(/^仓库/), "shop/a{Enter}shop/b");
    expect(screen.getByRole("combobox", { name: "shop/a 送到" })).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "shop/b 送到" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "刷新" })).toBeNull();
  });
});

describe("设置 › 渠道：编辑页和断开", () => {
  const openEdit = async (user: ReturnType<typeof userEvent.setup>, name: string) => {
    renderPage();
    await user.click(await screen.findByRole("button", { name: `编辑「${name}」` }));
    return screen.findByRole("form", { name: "编辑飞书" });
  };

  it("编辑飞书：密钥占位「已设置，留空不改」，没填密钥也能保存；群列表直接取，已指定的群带着当前的选择", async () => {
    const user = userEvent.setup();
    setupBridge({}, "space");
    const form = await openEdit(user, "ActSpace 机器人");
    expect(screen.getByRole("heading", { name: "编辑飞书" })).toBeInTheDocument();
    expect(within(form).getByLabelText(/App Secret/)).toHaveAttribute("placeholder", "已设置，留空不改");
    expect(within(form).getByRole("button", { name: "保存" })).toBeEnabled();
    await user.click(advancedToggle());
    expect(await screen.findByText("客服值班")).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "客服值班 送到" })).toHaveTextContent("官网活动页");
    expect(screen.getByRole("combobox", { name: "产品讨论群 送到" })).toHaveTextContent("跟默认走");
    expect(within(form).getByLabelText("名字")).toHaveValue("ActSpace 机器人");
  });

  it("已经指定、但机器人已经不在里面的群：照样列出，名字写群 ID，并写「机器人已不在这个群」，可以改回「跟默认走」", async () => {
    const user = userEvent.setup();
    const channel: ChannelView = {
      id: "ac1", kind: "feishu", name: "ActSpace 机器人", config: { appId: "cli_a1b2c3d4" }, hasSecret: true, spaceId: "spc_checkout", routes: { oc_left: "spc_site" }, filter: {}, replyAllowed: true,
      createdAt: "", updatedAt: "", status: { state: "connected" },
    };
    setupBridge({ "subscriptions.listChannels": async () => ({ ok: true as const, value: [channel] }) }, "space");
    const form = await openEdit(user, "ActSpace 机器人");
    await user.click(advancedToggle());
    expect(await screen.findByText("机器人已不在这个群")).toBeInTheDocument();
    expect(screen.getByText("oc_left")).toBeInTheDocument();
    await user.click(screen.getByRole("combobox", { name: "oc_left 送到" }));
    await user.click(screen.getByRole("option", { name: "跟默认走" }));
    expect(form).toBeInTheDocument();
  });

  it("断开：确认框写清后果，确认后删掉渠道、回到列表，那一行变回「接入」", async () => {
    const user = userEvent.setup();
    const removed = vi.fn(async () => ({ ok: true as const, value: undefined }));
    let channels: ChannelView[] | null = null;
    setupBridge({
      "subscriptions.listChannels": async () => ({ ok: true as const, value: channels ?? [] }),
      "subscriptions.deleteChannel": removed,
    }, "space");
    const base = { config: { appId: "cli_a1b2c3d4" }, hasSecret: true, spaceId: "spc_checkout", routes: {}, filter: {}, replyAllowed: true, createdAt: "", updatedAt: "", status: { state: "connected" as const } };
    channels = [{ ...base, id: "ac1", kind: "feishu", name: "ActSpace 机器人" }];
    const form = await openEdit(user, "ActSpace 机器人");
    await user.click(within(form).getByRole("button", { name: "断开" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(within(dialog).getByText("断开飞书")).toBeInTheDocument();
    expect(within(dialog).getByText("「ActSpace 机器人」的凭据会删掉，各个 Space 都不再收到它的消息。之前收到的消息还在。")).toBeInTheDocument();
    channels = [];
    await user.click(within(dialog).getByRole("button", { name: "断开" }));
    await waitFor(() => expect(removed).toHaveBeenCalledWith("ac1"));
    expect(await screen.findByRole("button", { name: "接入飞书" })).toBeInTheDocument();
    expect(screen.queryByRole("form")).toBeNull();
  });

  it("断开：点取消什么都不删；新建时没有「断开」按钮", async () => {
    const user = userEvent.setup();
    const removed = vi.fn();
    setupBridge({ "subscriptions.deleteChannel": removed }, "space");
    const form = await openEdit(user, "ActSpace 机器人");
    await user.click(within(form).getByRole("button", { name: "断开" }));
    await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "取消" }));
    expect(removed).not.toHaveBeenCalled();
    cleanup();
    setupBridge(NONE, "space");
    const fresh = await openConnect(user, "飞书");
    expect(within(fresh).queryByRole("button", { name: "断开" })).toBeNull();
  });

  it("返回按钮和「取消」都回到列表", async () => {
    const user = userEvent.setup();
    setupBridge({}, "space");
    await openEdit(user, "ActSpace 机器人");
    await user.click(screen.getByRole("button", { name: "返回渠道" }));
    expect(await screen.findByRole("heading", { name: "渠道" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "编辑「ActSpace 机器人」" }));
    await user.click(await screen.findByRole("button", { name: "取消" }));
    expect(await screen.findByRole("heading", { name: "渠道" })).toBeInTheDocument();
  });
});
