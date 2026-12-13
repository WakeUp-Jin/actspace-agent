import { afterEach, describe, expect, it } from "vitest";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { serverAgentId } from "@actspace/shared";
import { useServerAgentView } from "../components/space/roster/server-agent";
import { setupBridge } from "./helpers/bridge";

afterEach(cleanup);

// V1-05 §4：成员当前的模型是服务的默认绑定（host.describe 的 defaultModel），不是手视图列表的第一项。
const describeOf = (defaultModel: string) => async ({ method }: { method: string }) => {
  if (method !== "host.describe") throw new Error(`unexpected ${method}`);
  return { state: "connected", workspaces: [], models: [{ id: "m-flash", name: "Flash" }, { id: "m-pro", name: "Pro" }], defaultModel, role: "agent" };
};

describe("useServerAgentView 的模型", () => {
  it("同一连接的列表第一项是 Flash、默认绑定是 Pro：成员是 Pro", async () => {
    const mock = setupBridge({}, "space");
    const views = await mock.bridge.hosts.handList();
    mock.dispose?.();
    setupBridge({
      "hosts.handList": async () => views.map((view) => (view.hostId === "ev2" ? { ...view, firstModel: "Flash" } : view)),
      "hosts.call": describeOf("m-pro"),
    }, "space");
    const { result } = renderHook(() => useServerAgentView({ id: serverAgentId("ev2") }));
    await waitFor(() => expect(result.current?.model).toBe("Pro"));
  });

  it("还没读到默认绑定时是 null，不拿列表第一项顶替", async () => {
    const mock = setupBridge({}, "space");
    const views = await mock.bridge.hosts.handList();
    mock.dispose?.();
    setupBridge({
      "hosts.handList": async () => views.map((view) => (view.hostId === "ev2" ? { ...view, firstModel: "Flash" } : view)),
      "hosts.call": () => new Promise(() => undefined),
    }, "space");
    const { result } = renderHook(() => useServerAgentView({ id: serverAgentId("ev2") }));
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
    expect(result.current?.model).toBeNull();
  });
});
