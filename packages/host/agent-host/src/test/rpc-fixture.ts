import { HostError } from "@actspace/shared/host-protocol";
import { createHostRpc, type HostRpcOptions } from "../rpc.js";

export function fixtureRpc(options: HostRpcOptions) {
  return createHostRpc({
    acquireSession: async () => ({ getService: () => ({}), release() {} }),
    workspace: {
      async prepare(input) {
        const selected = options.config.workspaces.find(w => (!input.workspaceId || w.id === input.workspaceId) && (!input.workspaceRoot || w.path === input.workspaceRoot));
        if (!selected) throw new HostError("NOT_FOUND", "Workspace not published by Host");
        return { workspaceRoot: selected.path, async rollback() {} };
      },
      async registered(root) { return options.config.workspaces.some(w => w.path === root); },
    },
    ...options,
  });
}
