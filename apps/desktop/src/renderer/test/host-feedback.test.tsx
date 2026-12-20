import { serverAgentId } from "@actspace/shared";
import { encodeSessionLocator } from "@actspace/shared/session-locator";
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { App } from "../App";
import { HostConnectionsSettings } from "../components/settings/HostConnectionsSettings";
import { Composer } from "../components/Composer";
import { RunTargetContext } from "../target/run-target-context";
import { remoteSessionPrefs } from "../target/remote-session-prefs";
import { useRunTarget } from "../target/use-run-target";
import { projectionFixture } from "./projection-fixture";
import { mockContextSnapshot } from "./fixtures/workbenchFixture";
import { setupBridge } from "./helpers/bridge";

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  vi.restoreAllMocks();
});

// `hosts.list` 失败时 host-directory 打一条错误日志。下面三个用例测的就是这种失败：接住这条日志，核对只有它。
const LIST_FAILURE_LOG = ["Failed to list Host connections", expect.any(Error)] as const;

it.each([
  "System credential encryption is unavailable",
  "Error invoking remote method 'host:add': Error: Error while encrypting the text provided to safeStorage.encryptString. Encryption is not available.",
  "Error while decrypting the ciphertext provided to safeStorage.decryptString.",
])("explains local credential storage failure instead of blaming the server: %s", async message => {
  const logged = vi.spyOn(console, "error").mockImplementation(() => {});
  setupBridge({
    "hosts.list": async () => { throw new Error(message); }, "events.hostsChanged": () => () => {},
  });
  render(<HostConnectionsSettings />);
  const alert = await screen.findByRole("alert");
  expect(alert).toHaveTextContent("本机凭据存储不可用");
  expect(alert).toHaveTextContent("钥匙串");
  expect(alert).not.toHaveTextContent("服务器地址、网络");
  expect(logged).toHaveBeenCalledExactlyOnceWith(...LIST_FAILURE_LOG);
});

it("Windows 本机凭据存储错误不会引导用户查找钥匙串或密钥环", async () => {
  const platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("Win32");
  const logged = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    setupBridge({
      "hosts.list": async () => { throw new Error("System credential encryption is unavailable"); }, "events.hostsChanged": () => () => {},
    });
    render(<HostConnectionsSettings />);
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("本机凭据存储不可用");
    expect(alert).not.toHaveTextContent(/钥匙串|密钥环|macOS/);
    expect(logged).toHaveBeenCalledExactlyOnceWith(...LIST_FAILURE_LOG);
  } finally { platform.mockRestore(); }
});

it("keeps revoked device authorization distinct from a local keyring failure", async () => {
  const logged = vi.spyOn(console, "error").mockImplementation(() => {});
  setupBridge({
    "hosts.list": async () => { throw new Error("Device credential unavailable; pair again"); }, "events.hostsChanged": () => () => {},
  });
  render(<HostConnectionsSettings />);
  expect(await screen.findByRole("alert")).toHaveTextContent("设备授权已失效");
  expect(logged).toHaveBeenCalledExactlyOnceWith(...LIST_FAILURE_LOG);
});

it("switches the connection method to SSH and pairs with the selected alias", async () => {
  const CODE = "actspace://115.159.41.52:7000/K7QD-M2XP";
  const addByCode = vi.fn(async () => ({ id: "c", hostId: "h", name: "my-server", endpoint: { kind: "ssh", alias: "my-server", port: 7000 }, state: "connected" }));
  setupBridge({
    "hosts.list": async () => [], "hosts.addByCode": addByCode, "hosts.sshHosts": async () => [{ alias: "my-server", hostName: null }],
    "events.hostsChanged": () => () => {},
  } as never);
  render(<HostConnectionsSettings />);
  // 没有服务器时直接展开添加面板。
  await userEvent.click(await screen.findByLabelText("连接码"));
  await userEvent.paste(CODE);
  await userEvent.click(screen.getByRole("radio", { name: /走 SSH/ }));
  expect(await screen.findByRole("combobox", { name: "SSH 主机" })).toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "连接" }));
  await waitFor(() => expect(addByCode).toHaveBeenCalledWith({ code: CODE, requestId: expect.any(String), sshAlias: "my-server" }));
});

it.each([
  ["Error invoking remote method 'runtime-v2:fixed:session:get-page': HostDisconnectedError: Host connection lost; mutation acknowledgement may be unknown", "远端连接已断开"],
  ["Error invoking remote method 'runtime-v2:fixed:session:get-page': Error: Host is offline", "远端连接已断开"],
  ["Error invoking remote method 'runtime-v2:fixed:session:get-page': Error: internal failure", "消息加载失败，请稍后重试。"],
])("shows readable session errors and recovers through retry: %s", async (message, expected) => {
  const id = encodeSessionLocator({ hostId: "server", sessionId: "session" });
  let disconnected = true;
  const page = vi.fn(async () => {
    if (disconnected) throw new Error(message);
    return projectionFixture(id);
  });
  setupBridge({
    "app.getBootstrapState": async () => ({ appVersion: "test", dataRoot: "/tmp/test", sessionRoot: "/tmp/test", logRoot: "/tmp/test", tmpRoot: "/tmp/test", workspaceRoot: "/tmp/workspace" }),
    "workspaces.list": async () => ({ version: 1, items: [] }),
    "sessions.list": async () => [{ id, hostId: "server", hostName: "Cloud", connectionState: "offline", title: "Remote session", workspaceRoot: "/tmp/workspace", agentRunCount: 0, updatedAt: "2026-10-04T00:00:00Z" }],
    "sessions.getPage": page, "approvals.listPending": async () => [],
    "events.sessionLive": () => () => {}, "events.agentStream": () => () => {},
    "review.getSnapshot": async () => ({ ok: false }),
    "appearance.setUiZoom": () => {}, "appearance.setNativeTheme": () => {}, "events.shuttingDown": () => () => {},
  });
  render(<App />);
  const alert = await screen.findByRole("alert");
  expect(alert).toHaveTextContent(expected);
  expect(alert).not.toHaveTextContent("runtime-v2");
  expect(alert).not.toHaveTextContent("HostDisconnectedError");
  disconnected = false;
  fireEvent.click(screen.getByRole("button", { name: "重试" }));
  await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
  expect(page.mock.calls.length).toBeGreaterThan(1);
});

// 09 T18：新建页的运行位置和远端工作区是文字按钮 + 菜单（不再是原生 select）。
type User = ReturnType<typeof userEvent.setup>;

/** 远程会话从新建页的 Agent 选择器建：选一台服务器上的 Agent，运行目标就是这台服务器。 */
async function pickHost(user: User, name: string) {
  await user.click(await screen.findByRole("button", { name: "选择和谁开始" }));
  await user.click(await screen.findByRole("menuitemradio", { name: new RegExp(`^${name}`) }));
}

const serverAgent = (hostId: string, name: string) => ({
  schemaVersion: 1, id: serverAgentId(hostId), name, description: "", avatar: 1, model: null, scope: "global", origin: "server", server: { hostId }, createdAt: "2026-12-10T00:00:00.000Z",
});
const rosterOf = (...agents: ReturnType<typeof serverAgent>[]) => ({ "agents.watch": async (on: boolean) => ({ ok: true, value: on ? agents : [] }) });

async function pickWorkspace(user: User, name: string) {
  await user.click(screen.getByRole("button", { name: "选择工作区" }));
  await user.click(within(screen.getByRole("menu", { name: "选择工作区" })).getByRole("menuitemradio", { name: new RegExp(`^${name}`) }));
}

it("switches workspace and model to the selected blocked Host's own description", async () => {
  const user = userEvent.setup();
  const onSend = vi.fn();
  const hosts = ["ready", "blocked"].map(hostId => ({ id: hostId, hostId, name: hostId, state: "connected", endpoint: { kind: "wss", url: `wss://${hostId}.example/rpc` } }));
  setupBridge({
    "hosts.list": async () => hosts, "events.hostsChanged": () => () => {}, "events.hostEvent": () => () => {}, "events.hostUploadProgress": () => () => {}, "hosts.activate": async () => {},
    "hosts.call": async (input) => {
      const hostId = input?.hostId ?? "";
      return { state: hostId, workspaces: [{ id: "main", name: `${hostId} workspace`, path: `/${hostId}` }], models: [{ id: `${hostId}/model`, name: `${hostId} model` }], defaultModel: `${hostId}/model` };
    },
  });
  // 15 T6：新建页的运行目标由 useRunTarget 给出，经 RunTargetContext 交给 Composer（与 App 相同）。
  const local = {};
  function Harness() {
    const runTarget = useRunTarget({ sessionId: null, locked: false, local });
    // 选服务器 Agent 的效果：把运行目标设成这台服务器（选择器本身在会话页外壳里，这里直接调同一个入口）。
    return <RunTargetContext.Provider value={runTarget}><button type="button" onClick={() => runTarget.choices.selectHost("ready")}>用 ready</button><button type="button" onClick={() => runTarget.choices.selectHost("blocked")}>用 blocked</button><Composer contextSnapshot={mockContextSnapshot} onSend={onSend} surface="initial" executionContext={{ gitContext: null, runLocation: "this_mac" }} /></RunTargetContext.Provider>;
  }
  render(<Harness />);
  expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "用 ready" }));
  // 09 T13：远端模型和本机一样用模型按钮 + ModelPicker，分组以 Host 命名。
  const modelButton = await screen.findByRole("button", { name: "ready model" });
  expect(screen.queryByLabelText("远端模型")).not.toBeInTheDocument();
  expect(screen.getByLabelText("运行位置")).toHaveTextContent("ready");
  await waitFor(() => expect(screen.getByRole("button", { name: "选择工作区" })).toHaveTextContent("ready workspace"));
  // 远端没有分支按钮。
  expect(screen.queryByRole("button", { name: "选择分支" })).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "用 blocked" }));
  await waitFor(() => expect(modelButton).toHaveTextContent("blocked model"));
  await userEvent.click(modelButton);
  const menu = screen.getByRole("menu", { name: "模型" });
  const group = within(menu).getByRole("group", { name: "blocked" });
  expect(within(group).getByRole("button", { name: "blocked model" })).toBeInTheDocument();
  expect(within(menu).queryByText("ready model")).not.toBeInTheDocument();
  expect(within(menu).queryByRole("button", { name: /^编辑 / })).not.toBeInTheDocument();
  await userEvent.click(within(group).getByRole("button", { name: "blocked model" }));
  expect(screen.queryByRole("menu", { name: "模型" })).not.toBeInTheDocument();
  expect(localStorage.getItem("actspace:new-session-model:blocked")).toBe("blocked/model");
  expect(screen.getByRole("button", { name: "选择工作区" })).toHaveTextContent("blocked workspace");
  expect(screen.getByRole("button", { name: "选择工作区" })).not.toHaveTextContent("ready workspace");
  // 15 T7：Host 报告 blocked 时说明原因（host-unavailable），草稿照常编辑。运行位置按钮带状态点和短文案。
  const location = screen.getByLabelText("运行位置");
  expect(location).toHaveTextContent("blocked暂不接受任务");
  expect(location.querySelector("[data-tone]")).toHaveAttribute("data-tone", "pending");
  fireEvent.change(screen.getByLabelText("消息输入框"), { target: { value: "keep this draft" } });
  expect(screen.getByLabelText("消息输入框")).toHaveValue("keep this draft");
  const send = screen.getByRole("button", { name: "blocked 恢复上次的任务时出错，暂不接受新任务" });
  expect(send).toHaveAttribute("aria-disabled", "true");
  fireEvent.click(send);
  expect(onSend).not.toHaveBeenCalled();
  await user.hover(send);
  expect(await screen.findByRole("tooltip")).toHaveTextContent("blocked 恢复上次的任务时出错，暂不接受新任务");
});

it("creates the first remote Session on the selected Host and records its workspace", async () => {
  // 15 T6：App 按 RunTarget 判断远端发送；Host 不返回 workspaceId，创建时记进 remote-session-prefs。
  const id = encodeSessionLocator({ hostId: "server", sessionId: "created" });
  const host = { id: "server", hostId: "server", name: "Cloud", endpoint: { kind: "wss", url: "wss://cloud" }, state: "connected" };
  const create = vi.fn(async (_input: unknown) => projectionFixture(id));
  const submit = vi.fn(async () => ({ status: "queued", taskId: "task-1", snapshot: { sessionId: id, revision: 1, paused: false, queue: [], tasks: [], runs: [] } }));
  setupBridge({
    ...rosterOf(serverAgent("server", "Cloud")),
    "app.getBootstrapState": async () => ({ appVersion: "test", dataRoot: "/tmp/test", sessionRoot: "/tmp/test", logRoot: "/tmp/test", tmpRoot: "/tmp/test", workspaceRoot: "/tmp/workspace" }),
    "workspaces.list": async () => ({ version: 1, items: [] }),
    "sessions.list": async () => [], "sessions.getPage": async () => projectionFixture(id), "sessions.create": create, "approvals.listPending": async () => [],
    "hosts.list": async () => [host], "events.hostsChanged": () => () => {}, "events.hostEvent": () => () => {}, "events.hostUploadProgress": () => () => {}, "hosts.activate": async () => {},
    "hosts.call": async () => ({ state: "ready", role: "agent", workspaces: [{ id: "w1", name: "api", path: "/srv/api" }, { id: "w2", name: "web", path: "/srv/web" }], models: [{ id: "m", name: "Model" }], defaultModel: "m" }),
    "tasks.submit": submit, "tasks.command": async () => ({ snapshot: { sessionId: id, revision: 1, paused: false, queue: [], tasks: [], runs: [] } }),
    "events.sessionLive": () => () => {}, "events.agentStream": () => () => {},
    "review.getSnapshot": async () => ({ ok: false }),
    "appearance.setUiZoom": () => {}, "appearance.setNativeTheme": () => {}, "events.shuttingDown": () => () => {},
  });
  const user = userEvent.setup();
  render(<App />);
  await pickHost(user, "Cloud");
  await waitFor(() => expect(screen.getByRole("button", { name: "选择工作区" })).toHaveTextContent("api"));
  await pickWorkspace(user, "web");
  expect(screen.getByRole("button", { name: "选择工作区" })).toHaveTextContent("web");
  fireEvent.change(screen.getByLabelText("消息输入框"), { target: { value: "hello remote" } });
  await waitFor(() => expect(screen.getByRole("button", { name: "发送消息" })).toBeEnabled());
  fireEvent.click(screen.getByRole("button", { name: "发送消息" }));
  await waitFor(() => expect(create).toHaveBeenCalledWith(expect.objectContaining({ hostId: "server", workspaceId: "w2" })));
  await waitFor(() => expect(remoteSessionPrefs.get(id)?.workspaceId).toBe("w2"));
  // 15 T8：新建页选的模型也记到会话上。
  expect(remoteSessionPrefs.get(id)?.modelId).toBe("m");
  // 先卸载再删记录：界面还挂着时删，订阅这份记录的组件会在 act 之外更新。
  cleanup();
  remoteSessionPrefs.remove(id);
});

it("reports a recorded workspace that no longer exists on the Host", async () => {
  // 15 T7：已有会话记下的工作区在 Host 上找不到时不能发送，原因指向工作区。
  const id = encodeSessionLocator({ hostId: "server", sessionId: "gone" });
  remoteSessionPrefs.set(id, { workspaceId: "deleted" });
  setupBridge({
    "hosts.list": async () => [{ id: "server", hostId: "server", name: "Cloud", endpoint: { kind: "wss", url: "wss://cloud" }, state: "connected" }],
    "events.hostsChanged": () => () => {}, "events.hostEvent": () => () => {}, "hosts.activate": async () => {},
    "hosts.call": async () => ({ state: "ready", workspaces: [{ id: "w1", name: "api", path: "/srv/api" }], models: [{ id: "m", name: "Model" }], defaultModel: "m" }),
  });
  const { result } = renderHook(() => useRunTarget({ sessionId: id, locked: true, local: {} }));
  await waitFor(() => expect(result.current.readiness).toEqual({ state: "workspace-missing", workspaceId: "deleted" }));
  cleanup();
  remoteSessionPrefs.remove(id);
});

it("the run-location menu no longer lists remote machines or a connect entry", async () => {
  // 远程会话只从 Agent 选择器建；运行位置菜单只有本机和新建工作树。
  setupBridge({
    "app.getBootstrapState": async () => ({ appVersion: "test", dataRoot: "/tmp/test", sessionRoot: "/tmp/test", logRoot: "/tmp/test", tmpRoot: "/tmp/test", workspaceRoot: "/tmp/workspace" }),
    "workspaces.list": async () => ({ version: 1, items: [] }),
    "sessions.list": async () => [], "approvals.listPending": async () => [],
    "hosts.list": async () => [], "events.hostsChanged": () => () => {}, "events.hostEvent": () => () => {}, "events.hostUploadProgress": () => () => {}, "hosts.activate": async () => {},
    "events.sessionLive": () => () => {}, "events.agentStream": () => () => {},
    "review.getSnapshot": async () => ({ ok: false }),
    "appearance.setUiZoom": () => {}, "appearance.setNativeTheme": () => {}, "events.shuttingDown": () => () => {},
  });
  const user = userEvent.setup();
  render(<App />);
  await user.click(await screen.findByRole("button", { name: "选择运行位置" }));
  expect(screen.queryByRole("menuitem", { name: /远端机器|连接/ })).not.toBeInTheDocument();
  expect(screen.getByRole("menuitemradio", { name: "本机" })).toBeInTheDocument();
});
