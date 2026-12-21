import type { AgentApplicationContract } from "@actspace/agent-service";
import {
  isComputerUseApplicationRequestInput, isComputerUseDecideApplicationInput,
  isComputerUsePermissionsInput, isComputerUseResetApplicationsInput,
  isComputerUseSelectInput, isComputerUseSessionInput, isHarnessRunDirectory, sessionAgentOwner, type ComputerUseMode,
} from "@actspace/shared";
import { HostError, HostRequestError } from "@actspace/shared/host-protocol";
import { trustedDesktop } from "../server.js";
import { defineHostPlugin, isHandSession, withSessionService } from "./plugin.js";

export function eligibleComputerUseSession(
  session: Awaited<ReturnType<AgentApplicationContract["inspectSession"]>>, sessionId: string, dataRoot?: string,
) {
  return session.sessionId === sessionId && !session.lineage && !session.space && !sessionAgentOwner(session.ownerAgentId)
    && !session.harnessEngineer && !isHarnessRunDirectory(dataRoot, session.workspaceRoot)
    && session.accessState === "read-write" && (session.agentMode ?? session.agentForm) === "agent";
}

export const computerUsePlugin = defineHostPlugin("computer-use", ({ add, options, onDispose }) => {
  const { computerUse, computerUseSetup } = options;
  if (computerUseSetup) {
    add("computerUse.permissions", async (params, context) => {
      if (!trustedDesktop(context)) throw new HostError("FORBIDDEN", "Local desktop required");
      if (!isComputerUsePermissionsInput(params)) throw new HostRequestError("Invalid permission request");
      return computerUseSetup.permissions(params.request);
    });
    add("computerUse.resetApplications", async (params, context) => {
      if (!trustedDesktop(context)) throw new HostError("FORBIDDEN", "Local desktop required");
      if (!isComputerUseResetApplicationsInput(params)) throw new HostRequestError("Invalid reset request");
      await computerUseSetup.reset();
      return { ok: true };
    });
  }
  if (!computerUse) return;
  add("computerUse.applicationRequest", async (params, context) => {
    if (!trustedDesktop(context)) throw new HostError("FORBIDDEN", "Local desktop required");
    if (!isComputerUseApplicationRequestInput(params)) throw new HostRequestError("Invalid application request");
    return computerUse.preview(context, params.sessionId, params.requestId);
  });
  add("computerUse.decideApplication", async (params, context) => {
    if (!trustedDesktop(context)) throw new HostError("FORBIDDEN", "Local desktop required");
    if (!isComputerUseDecideApplicationInput(params)) throw new HostRequestError("Invalid application decision");
    computerUse.decide(context, params, options.approvals);
    return { ok: true };
  });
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
          if (!eligibleComputerUseSession(session, sessionId, options.config?.dataRoot)) {
            throw new HostError("FORBIDDEN", "Main desktop session required");
          }
          return session.modelSelection?.model ?? "default";
        }, signal), mode);
    });
  }
  onDispose(() => { void computerUse.release(); });
});
