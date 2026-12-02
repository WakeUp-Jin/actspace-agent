import { createContext, useContext, useSyncExternalStore } from "react";
import type { HostConnection, HostsState, HostsStore, HostView } from "./hosts-store";

export const HostsContext = createContext<HostsStore | null>(null);
export function useHostsStore(): HostsStore {
  const store = useContext(HostsContext);
  if (!store) throw new Error("HostsContext is missing");
  return store;
}
export function useHosts(): HostsState {
  const store = useHostsStore();
  return useSyncExternalStore(store.subscribe, store.getState, store.getState);
}
export function useActiveHost(): HostView | null {
  const state = useHosts();
  return state.hosts.find(host => host.hostId === state.activeHostId) ?? null;
}
export function useHost(hostId: string): HostView | null {
  return useHosts().hosts.find(host => host.hostId === hostId) ?? null;
}
export function useHostConnection(hostId: string): HostConnection | null {
  const store = useHostsStore();
  useHost(hostId);
  return store.connectionOf(hostId);
}
