import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ComponentProps, ReactNode } from "react";
import { afterEach, expect, it, vi } from "vitest";
import * as spacesApi from "../api/spaces";
import { clearPermissionReceipts } from "../components/space/model/remote-member";
import { COORD_TAB, tabInfo } from "../components/space/model/space-selectors";
import { resetSpaceStores } from "../components/space/model/space-store-registry";
import { SpaceDock } from "../components/space/session/SpaceDock";
import { MOCK_REMOTE_IDS, MOCK_SPACE_IDS } from "../mock/space-fixture";
import { createSessionLocalStore } from "../session/session-local-store";
import { overrideBridge, setupBridge } from "./helpers/bridge";

// 保留 Space 的真实订阅、权限菜单和确认框。只渲染输入框的状态行。
const projection = vi.hoisted(() => vi.fn());
vi.mock("../session", () => ({
  useOptionalSessionProjection: projection,
  useOptionalProjectionTarget: () => projection(),
  useProjectionSelect: (selector: (cell: unknown, overlay: null) => unknown) => selector(projection()?.cell ?? null, null),
}));
vi.mock("../components/Composer", () => ({ Composer: ({ statusRow }: { statusRow: ReactNode }) => statusRow }));
vi.mock("../components/space/session/use-space-agent-model", () => ({ useSpaceAgentModel: () => ({}) }));

afterEach(() => {
  cleanup();
  resetSpaceStores();
  clearPermissionReceipts();
  vi.restoreAllMocks();
});

async function openDock(spaceId: string, tabKey = COORD_TAB) {
  const { bridge } = setupBridge({}, "space");
  const result = await bridge.spaces.get(spaceId);
  if (!result.ok || !result.value) throw new Error("缺少测试 Space");
  const info = tabInfo(result.value, tabKey);
  if (!info?.sessionId) throw new Error("缺少测试会话");
  const { sessionId, name } = info;
  const update = vi.spyOn(spacesApi, "updateSpace");
  const setSession = vi.fn(async () => ({ ok: true }));
  overrideBridge({ "sessions.setPermissionMode": setSession });
  const setMember = vi.spyOn(spacesApi, "setSpaceMemberPermission");
  const refreshRelated = vi.fn();
  projection.mockReturnValue(tabKey === COORD_TAB ? null : {
    sessionId, cell: { snapshot: { permissionMode: "default" } }, bridge: { refreshRelated },
  });
  type Props = ComponentProps<typeof SpaceDock>;
  const runtime = { localStore: createSessionLocalStore(), queue: { tasks: { snapshot: () => undefined }, refresh: vi.fn() } } as unknown as Props["runtime"];
  const transcript: Props["transcript"] = { sessionRecord: null, isStreaming: false, isAborting: false, isCompacting: false, inputHistory: [] };
  render(<SpaceDock {...{ spaceId, tabKey, sessionId, runtime, transcript }} onSent={vi.fn()} />);
  return { user: userEvent.setup(), name, sessionId, update, setSession, setMember, refreshRelated };
}

const option = (name: string) => screen.getByRole("menuitemradio", { name });

it("协调页没有会话快照也能改整个 Space，确认后按 Space 推送更新图标", async () => {
  const spaceId = MOCK_SPACE_IDS.checkout;
  const { user, update, setSession, setMember } = await openDock(spaceId);
  const trigger = await screen.findByRole("button", { name: "Space 权限 · 替我审批" });
  expect(trigger).toHaveTextContent(/^$/);
  await user.click(trigger);
  expect(screen.getAllByRole("menuitemradio").map((row) => row.textContent)).toEqual(["自动", "替我审批", "完全权限"]);
  expect(option("替我审批")).toHaveAttribute("aria-checked", "true");
  expect(option("完全权限")).toHaveClass("text-danger");
  expect(option("完全权限").querySelector(".lucide-shield-off")).toHaveClass("text-danger");
  await user.click(option("完全权限"));
  const dialog = await screen.findByRole("alertdialog", { name: "为整个 Space 开启完全权限？" });
  expect(dialog).toHaveTextContent("覆盖协调 Agent 和所有成员");
  expect(dialog).toHaveTextContent("可绕过沙箱");
  const cancel = within(dialog).getByRole("button", { name: "取消" });
  expect(cancel).toHaveFocus();
  await user.click(cancel);
  await waitFor(() => expect(trigger).toHaveFocus());
  expect(update).not.toHaveBeenCalled();

  await user.click(trigger);
  await user.click(option("完全权限"));
  await user.click(await screen.findByRole("button", { name: "开启完全权限" }));
  await waitFor(() => expect(trigger).toHaveAccessibleName("Space 权限 · 完全权限"));
  expect(trigger.querySelector(".lucide-shield-off")).toHaveClass("text-danger");
  expect(trigger.querySelector(".lucide-chevron-down")).toHaveClass("text-text-muted");
  expect(update).toHaveBeenCalledExactlyOnceWith(spaceId, { memberPermission: "full-access" });
  expect(setSession).not.toHaveBeenCalled();
  expect(setMember).not.toHaveBeenCalled();
});

it("协调页重选当前值不提交，保存失败显示原因并保留原值", async () => {
  const { user, update, setSession } = await openDock(MOCK_SPACE_IDS.site);
  overrideBridge({ "spaces.update": async () => ({ ok: false, code: "UNAVAILABLE", message: "远程成员离线" }) });
  const trigger = await screen.findByRole("button", { name: "Space 权限 · 替我审批" });
  await user.click(trigger);
  await user.click(option("替我审批"));
  expect(update).not.toHaveBeenCalled();
  await user.click(trigger);
  await user.click(option("自动"));
  expect(await screen.findByRole("alert")).toHaveTextContent("远程成员离线");
  expect(option("替我审批")).toHaveAttribute("aria-checked", "true");
  expect(setSession).not.toHaveBeenCalled();
});

it("本机成员只改当前会话，确认时标明成员名", async () => {
  const { user, name, sessionId, update, setSession, setMember, refreshRelated } = await openDock(MOCK_SPACE_IDS.checkout, "agt_fe");
  await user.click(await screen.findByRole("button", { name: `${name} 会话权限 · 自动` }));
  await user.click(option("完全权限"));
  const dialog = await screen.findByRole("alertdialog", { name: `为 ${name} 的当前会话开启完全权限？` });
  expect(dialog).toHaveTextContent("仅影响这条会话");
  await user.click(within(dialog).getByRole("button", { name: "开启完全权限" }));
  expect(setSession).toHaveBeenCalledExactlyOnceWith({ sessionId, mode: "full-access" });
  expect(refreshRelated).toHaveBeenCalledWith(sessionId);
  expect(update).not.toHaveBeenCalled();
  expect(setMember).not.toHaveBeenCalled();
});

it("远程成员按版本单独提交，以执行方收紧后的回执为准", async () => {
  const spaceId = MOCK_SPACE_IDS.remote;
  const agentId = MOCK_REMOTE_IDS.ev2;
  const { user, name, update, setSession, setMember } = await openDock(spaceId, agentId);
  const trigger = await screen.findByRole("button", { name: `${name} 会话权限 · 替我审批` });
  await user.click(trigger);
  await user.click(option("完全权限"));
  await user.click(await screen.findByRole("button", { name: "开启完全权限" }));
  await waitFor(() => expect(trigger).toHaveAccessibleName(`${name} 会话权限 · 自动`));
  expect(setMember).toHaveBeenCalledExactlyOnceWith(spaceId, agentId, "full-access", 0);
  expect(update).not.toHaveBeenCalled();
  expect(setSession).not.toHaveBeenCalled();
});

it("归档 Space 只有只读提示，没有权限入口", async () => {
  await openDock(MOCK_SPACE_IDS.legacy);
  expect(await screen.findByRole("status")).toHaveTextContent("已归档");
  expect(screen.queryByRole("button", { name: /权限/ })).toBeNull();
});
