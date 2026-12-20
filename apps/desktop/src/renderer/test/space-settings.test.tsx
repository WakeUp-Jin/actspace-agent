import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ChannelView, SourceDefinition, SpaceDetail, SubscriptionProposal, SubscriptionView } from "@actspace/shared";

const mocks = vi.hoisted(() => ({
  updateSpace: vi.fn(),
  previewDeleteSpace: vi.fn(),
  createSubscription: vi.fn(),
  updateSubscription: vi.fn(),
  decideSubscriptionProposal: vi.fn(),
  listChannels: vi.fn(),
  listChannelRouteTargets: vi.fn(),
  openChannelSettings: vi.fn(),
  listSubscriptionSources: vi.fn(),
  testSubscriptionSource: vi.fn(),
  getAgentDetail: vi.fn(),
  updateAgent: vi.fn(),
  notifySpace: vi.fn(),
  leaveRemovedSpace: vi.fn(),
  model: { current: null as unknown },
  reloadSubscriptions: vi.fn(),
  reloadProposals: vi.fn(),
}));

vi.mock("../api/spaces", () => ({ updateSpace: mocks.updateSpace, previewDeleteSpace: mocks.previewDeleteSpace }));
vi.mock("../api/agents", () => ({ getAgentDetail: mocks.getAgentDetail, updateAgent: mocks.updateAgent }));
vi.mock("../api/subscriptions", () => ({
  createSubscription: mocks.createSubscription,
  updateSubscription: mocks.updateSubscription,
  decideSubscriptionProposal: mocks.decideSubscriptionProposal,
  listChannels: mocks.listChannels,
  listChannelRouteTargets: mocks.listChannelRouteTargets,
  listSubscriptionSources: mocks.listSubscriptionSources,
  testSubscriptionSource: mocks.testSubscriptionSource,
}));
vi.mock("../components/space/toast/space-toast", () => ({ notifySpace: mocks.notifySpace }));
vi.mock("../components/space/model/space-flow", () => ({ leaveRemovedSpace: mocks.leaveRemovedSpace, afterSpaceArchived: vi.fn() }));
vi.mock("../components/space/model/space-store-registry", () => ({
  useSpaceModel: () => mocks.model.current,
  useSpaceStoreActions: () => ({ reloadSubscriptions: mocks.reloadSubscriptions, reloadProposals: mocks.reloadProposals, retry: vi.fn() }),
}));
vi.mock("../components/space/dialogs/AgentModelSelect", () => ({
  AgentModelSelect: ({ ariaLabel }: { ariaLabel: string }) => <div aria-label={ariaLabel} role="combobox" />,
}));
vi.mock("../components/space/dialogs/AddMemberDialog", () => ({ AddMemberDialog: () => null }));
vi.mock("../components/space/dialogs/RemoveMemberDialog", () => ({ RemoveMemberDialog: () => null }));
vi.mock("../components/space/dialogs/ArchiveSpaceDialog", () => ({ ArchiveSpaceDialog: () => null }));
vi.mock("../components/space/dialogs/DeleteSpaceDialog", () => ({ DeleteSpaceDialog: () => null }));

import { BasicSection } from "../components/space/settings/BasicSection";
import { SpaceSettingsCrumb } from "../components/space/settings/SpaceSettingsCrumb";
import { SpaceSettingsPage } from "../components/space/settings/SpaceSettingsPage";
import { SubscriptionsSection } from "../components/space/settings/SubscriptionsSection";
import { SubscriptionForm } from "../components/space/settings/SubscriptionForm";
import { SubscriptionRow } from "../components/space/settings/SubscriptionRow";
import { deleteDescription } from "../components/space/settings/DangerSection";
import { resetSourceDefinitionsCache } from "../components/space/settings/source-meta";
import { resetAgentDetailCache } from "../components/space/settings/use-agent-detail";
import { nextRun } from "../components/space/settings/schedule-next";
import { initialFormState, testPrecheck, validateForm } from "../components/space/settings/subscription-form-model";
import { viewActions, viewStore } from "../components/space/model/view-store";
import { SpaceNavContext } from "../components/space/nav/space-nav-context";

// ---------- 夹具 ----------

const SCHEDULE: SourceDefinition = {
  kind: "schedule",
  displayName: "定时",
  supportsReply: false,
  configSchema: {
    account: [],
    filter: [
      { key: "mode", label: "定时方式", type: "select", required: true, options: [{ value: "interval", label: "每隔多久" }, { value: "daily", label: "每天" }, { value: "weekly", label: "每周" }, { value: "cron", label: "Cron" }] },
      { key: "minutes", label: "间隔分钟（至少 1）", type: "number" },
      { key: "time", label: "时间 HH:mm", type: "text" },
      { key: "weekday", label: "星期（0 为周日）", type: "number" },
      { key: "cron", label: "五段 cron 表达式", type: "text" },
      { key: "timezone", label: "时区", type: "text", required: true, default: "Asia/Shanghai" },
      { key: "text", label: "触发时发的话", type: "multiline", required: true },
    ],
  },
};
const WEBHOOK: SourceDefinition = {
  kind: "webhook",
  displayName: "Webhook",
  supportsReply: false,
  configSchema: {
    account: [],
    filter: [
      { key: "secret", label: "签名密钥", type: "secret", required: true, generate: true },
      { key: "template", label: "正文模板", type: "multiline" },
    ],
  },
};
const MAIL: SourceDefinition = {
  kind: "email",
  displayName: "邮件",
  supportsReply: true,
  configSchema: {
    account: [{ key: "email", label: "邮箱地址", type: "text", required: true }, { key: "secret", label: "密码", type: "secret", required: true }],
    filter: [{ key: "senders", label: "发信人白名单", type: "list", required: true }],
  },
};
const FEISHU: SourceDefinition = {
  kind: "feishu",
  displayName: "飞书",
  supportsReply: true,
  channel: { nameFrom: "appId", route: { label: "群", field: "chats", targets: "source" } },
  configSchema: { account: [{ key: "appId", label: "App ID", type: "text", required: true }, { key: "secret", label: "App Secret", type: "secret", required: true }], filter: [] },
};
const GITHUB: SourceDefinition = {
  kind: "github",
  displayName: "GitHub",
  supportsReply: true,
  channel: { nameFrom: "login", route: { label: "仓库", field: "repositories", targets: "field" } },
  configSchema: { account: [{ key: "login", label: "用户名", type: "text", required: true }, { key: "token", label: "令牌", type: "secret", required: true }], filter: [{ key: "repositories", label: "仓库", type: "list", required: true }] },
};
const SOURCES = [FEISHU, SCHEDULE, GITHUB, MAIL, WEBHOOK];

const space = { schemaVersion: 1, id: "spc_1", name: "发布冲刺", avatar: 0, instructions: "先问我", workDir: "/work/app", coordinator: { sessionId: "s0", model: null }, members: [], state: "active", createdAt: "2026-12-01T00:00:00Z" } as const;
const detail = { space, coordinator: { sessionId: "s0", model: null, status: "idle" }, members: [] } as unknown as SpaceDetail;

const view = (patch: Partial<SubscriptionView> = {}): SubscriptionView => ({
  id: "sb1", spaceId: "spc_1", name: "发布回调", source: "webhook", filter: { template: "{event}" }, replyAllowed: false, enabled: true, hasSecret: true,
  createdAt: "2026-12-01T00:00:00Z", createdBy: "user", status: { state: "connected" }, ...patch,
});
const proposal = (patch: Partial<SubscriptionProposal> = {}): SubscriptionProposal => ({
  id: "p1", spaceId: "spc_1", source: "webhook", name: "部署回调", filter: { template: "{env}" }, replyAllowed: false, reason: "想收部署结果", proposedAt: "2026-12-02T00:00:00Z", status: "pending", ...patch,
});

function setModel(options: { subs?: SubscriptionView[]; proposals?: SubscriptionProposal[]; phase?: string; detail?: SpaceDetail | null } = {}) {
  mocks.model.current = {
    phase: options.phase ?? "ready",
    detail: options.detail === undefined ? detail : options.detail,
    subscriptions: { status: "ready", value: options.subs ?? [] },
    proposals: { status: "ready", value: options.proposals ?? [] },
  };
}

const channel = (patch: Partial<ChannelView> & Pick<ChannelView, "id" | "kind" | "name">): ChannelView => ({
  config: {}, hasSecret: true, routes: {}, filter: {}, replyAllowed: true, createdAt: "2026-12-01T00:00:00Z", updatedAt: "2026-12-01T00:00:00Z", status: { state: "connected" }, ...patch,
});

/** 带外壳导航的渲染：「去设置」「去设置接入」经 `openChannelSettings` 走。 */
function renderWithNav(ui: React.ReactElement) {
  const nav = { openSpace: vi.fn(), openRoster: vi.fn(), openNewSpace: vi.fn(), openChannelSettings: mocks.openChannelSettings, openHostSettings: vi.fn() };
  return render(<SpaceNavContext.Provider value={nav}>{ui}</SpaceNavContext.Provider>);
}

beforeEach(() => {
  viewStore.reset();
  resetSourceDefinitionsCache();
  resetAgentDetailCache();
  for (const fn of Object.values(mocks)) if (typeof fn === "function" && "mockReset" in fn) (fn as ReturnType<typeof vi.fn>).mockReset();
  mocks.listSubscriptionSources.mockResolvedValue(SOURCES);
  mocks.listChannels.mockResolvedValue([]);
  mocks.previewDeleteSpace.mockResolvedValue({ runningMembers: 0, localAgents: [] });
  mocks.updateSpace.mockResolvedValue(space);
  setModel();
});
afterEach(() => cleanup());

// ---------- 失焦保存 ----------

describe("基本：失焦自动保存", () => {
  it("值没变不发请求", async () => {
    const user = userEvent.setup();
    render(<BasicSection detail={detail} />);
    const name = screen.getByLabelText("名字");
    await user.click(name);
    await user.tab();
    expect(mocks.updateSpace).not.toHaveBeenCalled();
    expect(mocks.notifySpace).not.toHaveBeenCalled();
  });

  it("改了名字，失焦保存并 toast「已保存」", async () => {
    const user = userEvent.setup();
    render(<BasicSection detail={detail} />);
    const name = screen.getByLabelText("名字");
    await user.clear(name);
    await user.type(name, "新名字");
    await user.tab();
    await waitFor(() => expect(mocks.updateSpace).toHaveBeenCalledWith("spc_1", { name: "新名字" }));
    expect(mocks.notifySpace).toHaveBeenCalledWith("已保存");
  });

  it("名字清空：toast「名字不能空」并还原，不请求", async () => {
    const user = userEvent.setup();
    render(<BasicSection detail={detail} />);
    const name = screen.getByLabelText("名字");
    await user.clear(name);
    await user.tab();
    expect(mocks.notifySpace).toHaveBeenCalledWith("名字不能空");
    expect(mocks.updateSpace).not.toHaveBeenCalled();
    expect(name).toHaveValue("发布冲刺");
  });

  it("工作目录选了文件夹就立即保存；失败时字段下红字写原因", async () => {
    mocks.updateSpace.mockRejectedValueOnce(new Error("目录不存在"));
    const user = userEvent.setup();
    render(<BasicSection detail={detail} />);
    await user.click(screen.getByRole("button", { name: "工作目录" }));
    await user.click(await screen.findByRole("menuitem", { name: "使用已有文件夹…" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("目录不存在");
    expect(mocks.updateSpace).toHaveBeenCalledWith("spc_1", { workDir: "/Users/mock/code/picked-folder" });
    expect(mocks.notifySpace).not.toHaveBeenCalledWith("已保存");
  });

  it("工作目录选最近使用的项：给它的绝对路径", async () => {
    const user = userEvent.setup();
    render(<BasicSection detail={detail} />);
    await user.click(screen.getByRole("button", { name: "工作目录" }));
    await user.click(await screen.findByRole("menuitemradio", { name: /site/ }));
    await waitFor(() => expect(mocks.updateSpace).toHaveBeenCalledWith("spc_1", { workDir: "/Users/mock/code/site" }));
  });

  it("成员权限：缺字段按「替我审批」显示，选项顺序是替我审批、完全权限、自动，没有确认框", async () => {
    render(<BasicSection detail={detail} />);
    await act(async () => {});
    const group = screen.getByRole("radiogroup", { name: "成员权限" });
    expect(within(group).getAllByRole("radio").map((radio) => radio.textContent)).toEqual(["替我审批", "完全权限", "自动"]);
    expect(within(group).getByRole("radio", { name: "替我审批" })).toHaveAttribute("aria-checked", "true");
    expect(screen.getByText("新加的成员照这里来；改了它，所有成员和协调 Agent 一起改。")).toBeInTheDocument();
  });

  it("成员权限：有字段就显示它；选中即保存，不弹确认框", async () => {
    const user = userEvent.setup();
    render(<BasicSection detail={{ ...detail, space: { ...detail.space, memberPermission: "default" } }} />);
    const group = screen.getByRole("radiogroup", { name: "成员权限" });
    expect(within(group).getByRole("radio", { name: "自动" })).toHaveAttribute("aria-checked", "true");
    await user.click(within(group).getByRole("radio", { name: "完全权限" }));
    expect(within(group).getByRole("radio", { name: "完全权限" })).toHaveAttribute("aria-checked", "true");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    await waitFor(() => expect(mocks.updateSpace).toHaveBeenCalledWith("spc_1", { memberPermission: "full-access" }));
    expect(mocks.notifySpace).toHaveBeenCalledWith("已保存");
  });

  it("成员权限：点已选的不请求；保存失败回滚并在行下写红字", async () => {
    mocks.updateSpace.mockRejectedValueOnce(new Error("这个 Space 已归档"));
    const user = userEvent.setup();
    render(<BasicSection detail={detail} />);
    const group = screen.getByRole("radiogroup", { name: "成员权限" });
    await user.click(within(group).getByRole("radio", { name: "替我审批" }));
    expect(mocks.updateSpace).not.toHaveBeenCalled();
    await user.click(within(group).getByRole("radio", { name: "自动" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("这个 Space 已归档");
    expect(within(group).getByRole("radio", { name: "替我审批" })).toHaveAttribute("aria-checked", "true");
    expect(within(group).getByRole("radio", { name: "自动" })).toHaveAttribute("aria-checked", "false");
    expect(mocks.notifySpace).not.toHaveBeenCalledWith("已保存");
  });

  it("说明按原样保存（不裁空白）", async () => {
    const user = userEvent.setup();
    render(<BasicSection detail={detail} />);
    const box = screen.getByLabelText("说明");
    await user.clear(box);
    await user.type(box, "第一行{Enter}第二行");
    await user.tab();
    await waitFor(() => expect(mocks.updateSpace).toHaveBeenCalledWith("spc_1", { instructions: "第一行\n第二行" }));
  });
});

// ---------- 订阅表单：纯逻辑 ----------

describe("订阅表单的校验和定时的下一次", () => {
  it("按字段表给出规范里的红字", () => {
    const empty = initialFormState(MAIL);
    expect(validateForm(MAIL, empty)).toBe("先给这条订阅起个名字");
    // 账号在渠道里管，订阅表单不再要「来源账号」。
    expect(validateForm(MAIL, { ...empty, name: "来信" })).toBe("发信人白名单不能空，至少填一个");
    expect(validateForm(MAIL, { ...empty, name: "来信", values: { senders: "a@b.com" } })).toBeNull();
    const schedule = initialFormState(SCHEDULE);
    expect(validateForm(SCHEDULE, { ...schedule, name: "晨报", values: { ...schedule.values, minutes: "30" } })).toBe("填触发时发的那段话");
  });

  it("检查连接的前置检查", () => {
    const empty = initialFormState(MAIL);
    expect(testPrecheck(MAIL, empty)).toBe("白名单是空的，收不到任何人的信");
    expect(testPrecheck(MAIL, { ...empty, values: { senders: "a@b.com" } })).toBeNull();
  });

  it("定时：每天的时间算出今天或明天，格式不对时报错", () => {
    const now = Date.UTC(2026, 11, 4, 0, 30); // 北京时间 8:30
    const daily = { mode: "daily", minutes: "", time: "09:00", weekday: "", cron: "", timezone: "Asia/Shanghai" };
    expect(nextRun(daily, now)).toEqual({ ok: true, text: "下一次：今天 09:00" });
    expect(nextRun({ ...daily, time: "08:00" }, now)).toEqual({ ok: true, text: "下一次：明天 08:00" });
    expect(nextRun({ ...daily, time: "9点" }, now)).toEqual({ ok: false });
    expect(nextRun({ ...daily, mode: "cron", cron: "0 9 * * 1-5" }, now)).toEqual({ ok: true, text: "下一次：今天 09:00" });
    expect(nextRun({ ...daily, mode: "cron", cron: "61 9 * * *" }, now)).toEqual({ ok: false });
    expect(nextRun({ ...daily, timezone: "不是时区" }, now)).toEqual({ ok: false });
    expect(nextRun({ ...daily, mode: "interval", minutes: "1e24" }, now)).toEqual({ ok: false });
  });

  it("删除说明：只写局部 Agent，交付的文件在工作目录里不会被删", () => {
    expect(deleteDescription(2)).toBe("2 个只在这里的 Agent 会一起消失。");
    expect(deleteDescription(0)).toBe("删除后找不回来。");
  });
});

// ---------- 订阅表单：界面 ----------

describe("订阅表单", () => {
  const renderForm = (source: SourceDefinition, extra: Partial<React.ComponentProps<typeof SubscriptionForm>> = {}) => {
    const onSaved = vi.fn();
    const onCancel = vi.fn();
    render(<SubscriptionForm spaceId="spc_1" source={source} onCancel={onCancel} onSaved={onSaved} {...extra} />);
    return { onSaved, onCancel };
  };

  it("订阅列表的收件时间和定时预览在页面静置时更新", () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2026-12-04T00:59:30Z"));
      const item = view({
        source: "schedule", name: "晨报", enabled: false,
        status: { state: "disabled", lastEventAt: new Date().toISOString() },
        filter: { mode: "daily", time: "09:00", timezone: "Asia/Shanghai", text: "早上好" },
      });
      render(<SubscriptionRow view={item} sourceName="定时" enabled={false} onEdit={vi.fn()} onToggle={vi.fn()} />);
      renderForm(SCHEDULE, { record: item });
      expect(screen.getByText(/上次收到 刚刚/)).toBeInTheDocument();
      expect(screen.getByTestId("schedule-next")).toHaveTextContent("今天 09:00");
      act(() => { vi.advanceTimersByTime(60_000); });
      expect(screen.getByText(/上次收到 1分钟前/)).toBeInTheDocument();
      expect(screen.getByTestId("schedule-next")).toHaveTextContent("明天 09:00");
    } finally {
      cleanup();
      vi.useRealTimers();
    }
  });

  it("定时来源：按方式显示输入，校验红字点保存之后才出现", async () => {
    const user = userEvent.setup();
    renderForm(SCHEDULE);
    expect(screen.getByText("订阅")).toBeInTheDocument();
    expect(screen.getByText(/新建 · 定时/)).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "每隔多久" })).toHaveAttribute("aria-checked", "true");
    expect(screen.getByLabelText(/间隔分钟/)).toBeInTheDocument();
    expect(screen.queryByLabelText(/时间 HH:mm/)).not.toBeInTheDocument();
    expect(screen.queryByTestId("form-problem")).toBeNull();
    await user.click(screen.getByRole("button", { name: "保存" }));
    expect(screen.getByTestId("form-problem")).toHaveTextContent("先给这条订阅起个名字");

    await user.click(screen.getByRole("radio", { name: "每周" }));
    expect(screen.getByLabelText(/时间 HH:mm/)).toBeInTheDocument();
    expect(screen.queryByLabelText(/间隔分钟/)).not.toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "星期" })).toBeInTheDocument();
  });

  it("定时来源：填好后新建，只提交当前方式的字段", async () => {
    mocks.createSubscription.mockResolvedValue(view({ id: "sb9", source: "schedule" }));
    const user = userEvent.setup();
    const { onSaved } = renderForm(SCHEDULE);
    await user.type(screen.getByPlaceholderText("给它起个好认的名字"), "晨报");
    await user.type(screen.getByLabelText(/间隔分钟/), "30");
    await user.type(screen.getByLabelText(/触发时发的话/), "查一下昨晚的构建");
    expect(screen.getByTestId("schedule-next")).toHaveTextContent("下一次：");
    await user.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() => expect(mocks.createSubscription).toHaveBeenCalled());
    expect(mocks.createSubscription).toHaveBeenCalledWith("spc_1", {
      name: "晨报", source: "schedule", filter: { mode: "interval", minutes: 30, timezone: "Asia/Shanghai", text: "查一下昨晚的构建" }, replyAllowed: false, enabled: true, createdBy: "user",
    });
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith({ name: "晨报" }));
  });

  it("没有「来源账号」字段，也不弹账号对话框；允许回复只在支持回复的来源出现", async () => {
    renderForm(MAIL);
    expect(screen.queryByText("来源账号")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /新账号/ })).not.toBeInTheDocument();
    expect(mocks.listChannels).not.toHaveBeenCalled();
    expect(screen.getByRole("switch", { name: "允许回复" })).toBeInTheDocument();
    cleanup();
    renderForm(SCHEDULE);
    expect(screen.queryByRole("switch", { name: "允许回复" })).not.toBeInTheDocument();
  });

  it("检查连接：前就知道不行的直接红字，不请求", async () => {
    const user = userEvent.setup();
    renderForm(MAIL);
    await user.click(screen.getByRole("button", { name: "检查连接" }));
    expect(screen.getByTestId("test-result")).toHaveTextContent("白名单是空的，收不到任何人的信");
    expect(mocks.testSubscriptionSource).not.toHaveBeenCalled();
  });

  it("检查连接：后端通过给绿字，失败写「连不上：原因」", async () => {
    const user = userEvent.setup();
    renderForm(WEBHOOK);
    mocks.testSubscriptionSource.mockResolvedValueOnce({ ok: true });
    await user.click(screen.getByRole("button", { name: "检查连接" }));
    expect(await screen.findByText("本机地址能收到请求")).toBeInTheDocument();
    mocks.testSubscriptionSource.mockResolvedValueOnce({ ok: false, message: "端口被占用" });
    await user.click(screen.getByRole("button", { name: "检查连接" }));
    expect(await screen.findByText("连不上：端口被占用")).toBeInTheDocument();
  });

  it("定时检查指出无效时间，修改配置后忽略旧结果", async () => {
    const user = userEvent.setup();
    renderForm(SCHEDULE);
    await user.type(screen.getByLabelText(/触发时发的话/), "晨报");
    const minutes = screen.getByLabelText(/间隔分钟/);
    const check = screen.getByRole("button", { name: "检查连接" });
    await user.type(minutes, "0");
    await user.click(check);
    expect(screen.getByTestId("test-result")).toHaveTextContent("时间格式不对");
    expect(mocks.testSubscriptionSource).not.toHaveBeenCalled();
    await user.clear(minutes);
    await user.type(minutes, "20");
    let finish!: (result: { ok: boolean; message: string }) => void;
    mocks.testSubscriptionSource.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    await user.click(check);
    await user.clear(minutes);
    await user.type(minutes, "30");
    await act(async () => { finish({ ok: true, message: "旧时间已通过" }); });
    expect(screen.queryByText("旧时间已通过")).toBeNull();
    mocks.testSubscriptionSource.mockResolvedValueOnce({ ok: true, message: "新时间已通过" });
    await user.click(check);
    expect(await screen.findByText("新时间已通过")).toBeInTheDocument();
  });

  it("保存失败：红字写在底栏，不关表单", async () => {
    mocks.createSubscription.mockRejectedValueOnce(new Error("名字重复了"));
    const user = userEvent.setup();
    const { onSaved } = renderForm(WEBHOOK);
    await user.type(screen.getByPlaceholderText("给它起个好认的名字"), "回调");
    await user.click(screen.getByRole("button", { name: "保存" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("名字重复了");
    expect(onSaved).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "保存" })).toBeEnabled();
  });
});

// ---------- webhook 密钥只显示一次 / 提议预填 ----------

describe("订阅分区", () => {
  it("webhook 新建：生成的密钥只显示一次，关掉就没了；之后只显示「已设置」", async () => {
    mocks.createSubscription.mockResolvedValue({ ...view({ id: "sb2", name: "新回调" }), generatedSecret: "feedface0123" });
    const user = userEvent.setup();
    render(<SubscriptionsSection spaceId="spc_1" />);
    await user.click(await screen.findByRole("button", { name: "新建" }));
    await user.click(await screen.findByRole("button", { name: /Webhook/ }));
    expect(screen.getByText("保存时生成，只显示一次。")).toBeInTheDocument();
    await user.type(screen.getByPlaceholderText("给它起个好认的名字"), "新回调");
    await user.click(screen.getByRole("button", { name: "保存" }));
    expect(await screen.findByTestId("generated-secret")).toHaveTextContent("feedface0123");
    expect(screen.getByText("只显示这一次，请现在复制。")).toBeInTheDocument();
    expect(mocks.notifySpace).toHaveBeenCalledWith("已保存订阅「新回调」");
    expect(mocks.reloadSubscriptions).toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "我已复制" }));
    await waitFor(() => expect(screen.queryByText("feedface0123")).not.toBeInTheDocument());
  });

  const ENDPOINT = `http://127.0.0.1:4318/webhook/${"ab".repeat(24)}`;

  it("webhook 新建：还没分配端口，地址写「保存后分配」", async () => {
    const user = userEvent.setup();
    render(<SubscriptionsSection spaceId="spc_1" />);
    await user.click(await screen.findByRole("button", { name: "新建" }));
    await user.click(await screen.findByRole("button", { name: /Webhook/ }));
    expect(screen.getByTestId("webhook-address-hint")).toHaveTextContent("保存后分配");
    expect(screen.queryByTestId("webhook-address")).not.toBeInTheDocument();
  });

  it("webhook 编辑：地址是后端给的真实 /webhook/<48 位十六进制>，不是占位，也不含密钥", async () => {
    setModel({ subs: [view({ endpoint: ENDPOINT })] });
    const user = userEvent.setup();
    render(<SubscriptionsSection spaceId="spc_1" />);
    await user.click(await screen.findByRole("button", { name: "编辑「发布回调」" }));
    const address = screen.getByTestId("webhook-address");
    expect(address).toHaveTextContent(ENDPOINT);
    expect(address.textContent).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/webhook\/[a-f0-9]{48}$/);
    expect(address.textContent).not.toContain("/hooks/");
  });

  it("webhook 编辑：订阅停用时没有地址，写「启用后分配」；启用但还没拿到地址写「保存后分配」", async () => {
    setModel({ subs: [view({ enabled: false, status: { state: "disabled" } })] });
    const user = userEvent.setup();
    const { unmount } = render(<SubscriptionsSection spaceId="spc_1" />);
    await user.click(await screen.findByRole("button", { name: "编辑「发布回调」" }));
    expect(screen.getByTestId("webhook-address-hint")).toHaveTextContent("启用后分配");
    unmount();
    setModel({ subs: [view()] });
    render(<SubscriptionsSection spaceId="spc_1" />);
    await user.click(await screen.findByRole("button", { name: "编辑「发布回调」" }));
    expect(screen.getByTestId("webhook-address-hint")).toHaveTextContent("保存后分配");
  });

  it("webhook 编辑：不显示明文，只有「已设置」和「重新生成」；重新生成保存时给空串并再显示一次新明文", async () => {
    setModel({ subs: [view({ endpoint: ENDPOINT })] });
    mocks.updateSubscription.mockResolvedValue({ ...view(), generatedSecret: "newsecret999" });
    const user = userEvent.setup();
    render(<SubscriptionsSection spaceId="spc_1" />);
    await user.click(await screen.findByRole("button", { name: "编辑「发布回调」" }));
    expect(screen.getByText("已设置")).toBeInTheDocument();
    expect(screen.queryByTestId("generated-secret")).not.toBeInTheDocument();
    expect(screen.getByTestId("webhook-address")).toHaveTextContent(ENDPOINT);
    await user.click(screen.getByRole("button", { name: "重新生成" }));
    await user.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() => expect(mocks.updateSubscription).toHaveBeenCalled());
    expect(mocks.updateSubscription).toHaveBeenCalledWith("spc_1", "sb1", expect.objectContaining({ secret: "" }));
    expect(await screen.findByTestId("generated-secret")).toHaveTextContent("newsecret999");
  });

  it("列表：状态标签、第二行、出错原因；开关立即保存，失败 toast 原因并还原", async () => {
    setModel({ subs: [
      view({ id: "a", name: "好的", status: { state: "connected", lastEventAt: new Date(Date.now() - 3 * 60_000).toISOString() } }),
      view({ id: "b", name: "坏的", status: { state: "error", reason: "令牌失效" } }),
    ] });
    mocks.updateSubscription.mockRejectedValueOnce(new Error("没改成功"));
    const user = userEvent.setup();
    render(<SubscriptionsSection spaceId="spc_1" />);
    expect(await screen.findByText("已连接")).toBeInTheDocument();
    expect(screen.getByText("出错")).toBeInTheDocument();
    expect(screen.getByText("令牌失效")).toBeInTheDocument();
    expect(screen.getByText(/还没收到过/)).toBeInTheDocument();
    const toggle = screen.getByRole("switch", { name: "好的 开关" });
    expect(toggle).toHaveAttribute("aria-checked", "true");
    await user.click(toggle);
    expect(mocks.updateSubscription).toHaveBeenCalledWith("spc_1", "a", { enabled: false });
    await waitFor(() => expect(mocks.notifySpace).toHaveBeenCalledWith("没改成功"));
    await waitFor(() => expect(screen.getByRole("switch", { name: "好的 开关" })).toHaveAttribute("aria-checked", "true"));
  });

  it("两组分开：定时与 Webhook 在上，接到这里的渠道在下；都空时各写各的话", async () => {
    render(<SubscriptionsSection spaceId="spc_1" />);
    expect(await screen.findByText("还没有定时或 Webhook。")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "定时与 Webhook" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "接到这里的渠道" })).toBeInTheDocument();
    expect(screen.getByText("在 设置 › 渠道 里管理")).toBeInTheDocument();
    expect(screen.getByText("还没有渠道送到这里。")).toBeInTheDocument();
  });

  it("没有渠道送到这里：「去设置接入」打开全局设置的渠道页，并带上这个 Space", async () => {
    const user = userEvent.setup();
    renderWithNav(<SubscriptionsSection spaceId="spc_1" />);
    await user.click(await screen.findByRole("button", { name: "去设置接入" }));
    expect(mocks.openChannelSettings).toHaveBeenCalledWith({ spaceId: "spc_1" });
  });

  it("托管订阅在「接到这里的渠道」里只读：没有开关和编辑，第二行说送哪些，「去设置」直接进那个渠道", async () => {
    setModel({ subs: [
      view({ id: "own", name: "晨报", source: "schedule" }),
      view({ id: "m1", name: "飞书 · cli_a5f2", source: "feishu", managedBy: "ac1" }),
      view({ id: "m2", name: "GitHub · wakeup", source: "github", managedBy: "ac2", status: { state: "error", reason: "令牌已过期" } }),
    ] });
    mocks.listChannels.mockResolvedValue([
      channel({ id: "ac1", kind: "feishu", name: "飞书 · cli_a5f2", spaceId: "spc_1" }),
      channel({ id: "ac2", kind: "github", name: "GitHub · wakeup", spaceId: "spc_2", routes: { "shop/web": "spc_1", "shop/api": "spc_1" } }),
    ]);
    const user = userEvent.setup();
    renderWithNav(<SubscriptionsSection spaceId="spc_1" />);
    expect(await screen.findByText("默认送到这里")).toBeInTheDocument();
    expect(screen.getByText("这些仓库送到这里：shop/web、shop/api")).toBeInTheDocument();
    expect(screen.getByText("令牌已过期")).toBeInTheDocument();
    // 只有自己的那条有开关和编辑。
    expect(screen.getAllByRole("switch")).toHaveLength(1);
    expect(screen.getByRole("switch", { name: "晨报 开关" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /编辑「飞书/ })).not.toBeInTheDocument();
    const goButtons = screen.getAllByText("去设置");
    expect(goButtons).toHaveLength(2);
    await user.click(goButtons[0]!);
    expect(mocks.openChannelSettings).toHaveBeenCalledWith({ channelId: "ac1", spaceId: "spc_1" });
  });

  it("飞书指定的群：第二行用群名，群名要不到就退回群 ID", async () => {
    setModel({ subs: [view({ id: "m1", name: "飞书 · cli_a5f2", source: "feishu", managedBy: "ac1" })] });
    mocks.listChannels.mockResolvedValue([channel({ id: "ac1", kind: "feishu", name: "飞书 · cli_a5f2", spaceId: "spc_2", routes: { oc_93c2: "spc_1", oc_zzzz: "spc_1" } })]);
    mocks.listChannelRouteTargets.mockResolvedValue([{ key: "oc_93c2", label: "客服值班" }]);
    renderWithNav(<SubscriptionsSection spaceId="spc_1" />);
    expect(await screen.findByText("这些群送到这里：客服值班、oc_zzzz")).toBeInTheDocument();
    expect(mocks.listChannelRouteTargets).toHaveBeenCalledTimes(1);
  });

  it("「新建」选来源只有定时和 Webhook，飞书、邮件、GitHub 不在里面", async () => {
    const user = userEvent.setup();
    render(<SubscriptionsSection spaceId="spc_1" />);
    await user.click(await screen.findByRole("button", { name: "新建" }));
    const picker = await screen.findByRole("region", { name: "选来源" });
    expect(within(picker).getByText("定时")).toBeInTheDocument();
    expect(within(picker).getByText("Webhook")).toBeInTheDocument();
    expect(within(picker).queryByText("邮件")).not.toBeInTheDocument();
    expect(within(picker).getAllByRole("button")).toHaveLength(3); // 面包屑「订阅」加两张卡
  });

  it("订阅提议：预填，保存时一并把提议记为同意（不再另建订阅）", async () => {
    setModel({ proposals: [proposal()] });
    mocks.decideSubscriptionProposal.mockResolvedValue(view({ id: "sb3", name: "部署回调" }));
    act(() => viewActions.openSettings("subscriptions", { kind: "new-subscription", proposalId: "p1" }));
    const user = userEvent.setup();
    render(<SubscriptionsSection spaceId="spc_1" />);
    const name = await screen.findByPlaceholderText("给它起个好认的名字");
    expect(name).toHaveValue("部署回调");
    expect(screen.getByLabelText("正文模板")).toHaveValue("{env}");
    expect(viewStore.getState().settingsTarget).toBeNull();
    await user.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() => expect(mocks.decideSubscriptionProposal).toHaveBeenCalled());
    expect(mocks.decideSubscriptionProposal).toHaveBeenCalledWith("spc_1", "p1", {
      decision: "approve",
      subscription: expect.objectContaining({ name: "部署回调", source: "webhook", createdBy: "proposal", filter: { template: "{env}" } }),
    });
    expect(mocks.createSubscription).not.toHaveBeenCalled();
    await waitFor(() => expect(mocks.reloadProposals).toHaveBeenCalled());
  });

  it("订阅提议：点取消提议保持待处理（不请求）", async () => {
    setModel({ proposals: [proposal()] });
    act(() => viewActions.openSettings("subscriptions", { kind: "new-subscription", proposalId: "p1" }));
    const user = userEvent.setup();
    render(<SubscriptionsSection spaceId="spc_1" />);
    await screen.findByPlaceholderText("给它起个好认的名字");
    await user.click(screen.getByRole("button", { name: "取消" }));
    expect(mocks.decideSubscriptionProposal).not.toHaveBeenCalled();
    expect(screen.getByText("还没有定时或 Webhook。")).toBeInTheDocument();
  });

  it("目标是某条订阅：进来直接打开它的编辑", async () => {
    setModel({ subs: [view()] });
    act(() => viewActions.openSettings("subscriptions", { kind: "subscription", id: "sb1" }));
    render(<SubscriptionsSection spaceId="spc_1" />);
    expect(await screen.findByDisplayValue("发布回调")).toBeInTheDocument();
    expect(screen.getByText(/编辑 · Webhook/)).toBeInTheDocument();
  });
});

// ---------- 页面外壳 ----------

describe("设置页外壳", () => {
  it("四项导航，切换记在 viewStore；归档与删除分区不再请求预览", async () => {
    const user = userEvent.setup();
    render(<SpaceSettingsPage spaceId="spc_1" />);
    const nav = screen.getByRole("navigation", { name: "Space 设置" });
    expect(within(nav).getAllByRole("button").map((button) => button.textContent)).toEqual(["基本", "订阅", "成员", "归档与删除"]);
    await user.click(within(nav).getByRole("button", { name: "归档与删除" }));
    expect(viewStore.getState().settingsSection).toBe("danger");
    expect(await screen.findByText("删除后找不回来。")).toBeInTheDocument();
    expect(mocks.previewDeleteSpace).not.toHaveBeenCalled();
  });

  it("标题栏面包屑的「返回 Space」和 Space 名都关掉设置页", async () => {
    const user = userEvent.setup();
    for (const name of [/返回 Space/, new RegExp(space.name)]) {
      act(() => viewActions.openSettings("basic"));
      render(<SpaceSettingsCrumb spaceId="spc_1" />);
      await user.click(screen.getByRole("button", { name }));
      expect(viewStore.getState().screen).toBe("chat");
      cleanup();
    }
  });

  it("Space 已被删：toast 并切走", async () => {
    setModel({ phase: "missing", detail: null });
    render(<SpaceSettingsPage spaceId="spc_1" />);
    await waitFor(() => expect(mocks.leaveRemovedSpace).toHaveBeenCalledWith(expect.anything(), "spc_1"));
    expect(mocks.notifySpace).toHaveBeenCalledWith("这个 Space 已被删除");
  });

  it("已归档的 Space 进不了设置页", async () => {
    act(() => viewActions.openSettings("basic"));
    setModel({ detail: { ...detail, space: { ...space, state: "archived" } } as unknown as SpaceDetail });
    render(<SpaceSettingsPage spaceId="spc_1" />);
    await waitFor(() => expect(viewStore.getState().screen).toBe("chat"));
  });

  it("成员：空列表写规范里的话；有成员时每行懒加载一次详情，显示配置摘要", async () => {
    mocks.getAgentDetail.mockResolvedValue({
      agent: { id: "ag1", name: "后端", model: null }, config: { bundles: ["git-tools"], contextFiles: ["system.md"] }, spaces: [], recentSessions: [],
    });
    act(() => viewActions.openSettings("members"));
    setModel({ detail: { ...detail, members: [] } as unknown as SpaceDetail });
    const { unmount } = render(<SpaceSettingsPage spaceId="spc_1" />);
    expect(screen.getByText("这个 Space 还没有成员。从名册里加，或者让协调 Agent 去拉。")).toBeInTheDocument();
    unmount();
    setModel({ detail: { ...detail, members: [{ agentId: "ag1", sessionId: "s1", name: "后端", avatar: 1, local: true, status: "idle" }] } as unknown as SpaceDetail });
    render(<SpaceSettingsPage spaceId="spc_1" />);
    expect(await screen.findByText("git-tools")).toBeInTheDocument();
    expect(screen.getByText("system.md")).toBeInTheDocument();
    expect(screen.getByText("只在这个 Space")).toBeInTheDocument();
    expect(mocks.getAgentDetail).toHaveBeenCalledTimes(1);
  });
});
