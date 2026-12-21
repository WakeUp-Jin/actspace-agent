import { sessionAgentOwner, isComputerUseSelectInput, isComputerUseSessionInput, isHarnessRunDirectory, type ComputerUseMode } from "@actspace/shared";
import { HostError, HostRequestError } from "@actspace/shared/host-protocol";
import { trustedDesktop } from "../server.js";
import { defineHostPlugin, isHandSession, withSessionService } from "./plugin.js";

export const computerUsePlugin = defineHostPlugin("computer-use", ({ add, options, onDispose }) => {
  const computerUse = options.computerUse;
  if (!computerUse) return;
  for (const action of ["select", "getState", "pause", "resume", "stop"] as const) {
    const method = `computerUse.${action}` as const;
    add(method, async (params, context) => {
      let mode: ComputerUseMode | undefined;
      if (action === "select") {
        if (!isComputerUseSelectInput(params)) throw new HostRequestError("Invalid window selection");
        mode = params.mode;
      } else if (!isComputerUseSessionInput(params)) throw new HostRequestError("Invalid session");
      const { sessionId } = params;
      if (!trustedDesktop(context) || isHandSession(options, sessionId)) throw new HostError("FORBIDDEN", "Local desktop required");
      // Only selection and resume need a live Harness. Release it before the system picker opens.
      return computerUse.control(action, context, sessionId, signal =>
        withSessionService(options, sessionId, method, params, async () => {
          const session = await options.application.inspectSession(sessionId);
          if (session.sessionId !== sessionId || session.lineage || session.space || sessionAgentOwner(session.ownerAgentId) ||
              session.harnessEngineer || isHarnessRunDirectory(options.config?.dataRoot, session.workspaceRoot) ||
              session.accessState !== "read-write" || (session.agentMode ?? session.agentForm) !== "agent") {
            throw new HostError("FORBIDDEN", "Main desktop session required");
          }
          return session.modelSelection?.model ?? "default";
        }, signal), mode);
    });
  }
  onDispose(() => { void computerUse.release(); });
});
