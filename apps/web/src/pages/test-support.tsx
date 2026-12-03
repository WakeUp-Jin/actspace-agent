import type { ApprovalRequest } from "@actspace/shared/runtime-v2";
import { render, type RenderResult } from "@testing-library/react";
import type { ReactElement } from "react";
import { HostsStore } from "../connection/hosts-store";
import { HostsContext } from "../connection/use-hosts";
import { fakeHosts, type FakeHostOptions, type Handler } from "../test/helpers/fake-host";
import { ToastProvider } from "../ui/Toast";

const urls: Record<string, string> = { a: "ws://a:4317/rpc", b: "ws://b:4317/rpc" };

/** 用真正的 HostsStore 连两台假服务器（a、b）；approvals 按 hostId 放进 host.observe 的快照。 */
export async function realHosts(options: { readonly a?: FakeHostOptions; readonly b?: FakeHostOptions; readonly pair?: readonly ("a" | "b")[]; readonly approvals?: Partial<Record<"a" | "b", readonly ApprovalRequest[]>>; readonly sessions?: Partial<Record<"a" | "b", unknown[]>> } = {}) {
  const extra = (hostId: "a" | "b", base?: Handler): Handler => (request, socket) => {
    if (request.method === "host.observe") return { subscriptionId: `sub-${hostId}`, snapshot: { approvals: options.approvals?.[hostId] ?? [], state: "ready", running: [] } };
    if (request.method === "sessions.list") return options.sessions?.[hostId] ?? [];
    return base?.(request, socket);
  };
  const factory = fakeHosts({ [urls.a]: { hostId: "a", hostName: "办公室", ...options.a, extra: extra("a", options.a?.extra) }, [urls.b]: { hostId: "b", hostName: "家里", ...options.b, extra: extra("b", options.b?.extra) } });
  const store = new HostsStore({ createSocket: factory.create, storage: localStorage });
  for (const id of options.pair ?? ["a"]) await store.pair({ address: `${id}:4317`, code: "K7QD-M2XP" }, "Safari · iPhone");
  return { store, factory };
}

export function renderWithStore(store: HostsStore, ui: ReactElement): RenderResult {
  return render(<HostsContext.Provider value={store}><ToastProvider>{ui}</ToastProvider></HostsContext.Provider>);
}
