import { desktopBridgeContract as contract, desktopBridgeRoutes as routes } from "@actspace/shared/desktop-bridge";
import type { IpcRegistrar } from "./registry";
import type { DesktopRpc } from "../service";
import { sessionRef } from "../remote-hosts/session-router";
import { missingSession } from "../remote-hosts/sessions";
import type { RemoteSessionCache } from "../remote-hosts/session-cache";

export function registerDirect(ipc: IpcRegistrar, rpc: DesktopRpc, cache: RemoteSessionCache) {
  const revision = async () => (await rpc.request("settings.getV4", {})).revision;

  // The local Desktop owns system and application grants. Never resolve a remote route here.
  ipc.handle(contract.computerUse.permissions, input => rpc.request(routes["computerUse.permissions"].method, input));
  ipc.handle(contract.computerUse.resetApplications, input => rpc.request(routes["computerUse.resetApplications"].method, input));
  ipc.handle(contract.computerUse.applicationRequest, input => rpc.request(routes["computerUse.applicationRequest"].method, input));
  ipc.handle(contract.computerUse.decideApplication, input => rpc.request(routes["computerUse.decideApplication"].method, input));
  ipc.handle(contract.computerUse.getState, input => rpc.request(routes["computerUse.getState"].method, input));
  ipc.handle(contract.computerUse.select, input => rpc.request(routes["computerUse.select"].method, input));
  ipc.handle(contract.computerUse.pause, input => rpc.request(routes["computerUse.pause"].method, input));
  ipc.handle(contract.computerUse.resume, input => rpc.request(routes["computerUse.resume"].method, input));
  ipc.handle(contract.computerUse.stop, input => rpc.request(routes["computerUse.stop"].method, input));

  ipc.handle(contract.tasks.readBackgroundOutput, input => {
    const { hostId, sessionId } = sessionRef(input.sessionId);
    return rpc.request(routes["tasks.readBackgroundOutput"].method, { ...input, sessionId }, hostId);
  });
  ipc.handle(contract.tasks.stopBackground, input => {
    const { hostId, sessionId } = sessionRef(input.sessionId);
    return rpc.request(routes["tasks.stopBackground"].method, { ...input, sessionId }, hostId);
  });

  ipc.handle(contract.workspaces.list, () => rpc.request(routes["workspaces.list"].method, {}));
  ipc.handle(contract.workspaces.setVisibility, input => rpc.request(routes["workspaces.setVisibility"].method, input));
  ipc.handle(contract.workspaces.getGitContext, input => rpc.request(routes["workspaces.getGitContext"].method, input));
  ipc.handle(contract.workspaces.listMarkdownFiles, input => rpc.request(routes["workspaces.listMarkdownFiles"].method, input));
  ipc.handle(contract.workspaces.readFile, input => rpc.request(routes["workspaces.readFile"].method, input));
  ipc.handle(contract.workspaces.statFile, input => rpc.request(routes["workspaces.statFile"].method, input));
  ipc.handle(contract.workspaces.getEnvironment, input => rpc.request(routes["workspaces.getEnvironment"].method, input));
  ipc.handle(contract.workspaces.createBranch, input => rpc.request(routes["workspaces.createBranch"].method, input));
  ipc.handle(contract.workspaces.switchBranch, input => rpc.request(routes["workspaces.switchBranch"].method, input));
  ipc.handle(contract.workspaces.commit, input => rpc.request(routes["workspaces.commit"].method, input));
  ipc.handle(contract.workspaces.push, input => rpc.request(routes["workspaces.push"].method, input));
  ipc.handle(contract.workspaces.commitAndPush, input => rpc.request(routes["workspaces.commitAndPush"].method, input));

  ipc.handle(contract.review.getSnapshot, input => rpc.request(routes["review.getSnapshot"].method, input));
  ipc.handle(contract.review.refreshSnapshot, input => rpc.request(routes["review.refreshSnapshot"].method, input));
  ipc.handle(contract.review.getFileDiffs, input => rpc.request(routes["review.getFileDiffs"].method, input));
  ipc.handle(contract.review.getFileContents, input => rpc.request(routes["review.getFileContents"].method, input));
  ipc.handle(contract.review.listBranches, input => rpc.request(routes["review.listBranches"].method, input));
  ipc.handle(contract.review.listCommits, input => rpc.request(routes["review.listCommits"].method, input));

  ipc.handle(contract.sessions.getPreview, async input => {
    const { hostId, sessionId } = sessionRef(input.sessionId);
    try {
      const preview = await cache.read(routes["sessions.getPreview"].method, { sessionId }, hostId);
      return preview && { ...preview, sessionId: input.sessionId };
    } catch (error) {
      if (missingSession(error)) return null;
      throw error;
    }
  });
  ipc.handle(contract.sessions.interruptSubagent, input => {
    const { hostId, sessionId } = sessionRef(input.sessionId);
    return rpc.request(routes["sessions.interruptSubagent"].method, { ...input, sessionId }, hostId);
  });
  ipc.handle(contract.sessions.setWorkspace, input => {
    const { hostId, sessionId } = sessionRef(input.sessionId);
    return rpc.request(routes["sessions.setWorkspace"].method, { ...input, sessionId }, hostId);
  });
  ipc.handle(contract.sessions.describeContextPanel, input => {
    const { hostId, sessionId } = sessionRef(input.sessionId);
    return rpc.request(routes["sessions.describeContextPanel"].method, { ...input, sessionId }, hostId);
  });
  ipc.handle(contract.sessions.listContextPaths, input => {
    const { hostId, sessionId } = sessionRef(input.sessionId);
    return rpc.request(routes["sessions.listContextPaths"].method, { ...input, sessionId }, hostId);
  });
  ipc.handle(contract.sessions.listContextEntries, input => {
    const { hostId, sessionId } = sessionRef(input.sessionId);
    return rpc.request(routes["sessions.listContextEntries"].method, { ...input, sessionId }, hostId);
  });
  ipc.handle(contract.sessions.readContextEntry, input => {
    const { hostId, sessionId } = sessionRef(input.sessionId);
    return rpc.request(routes["sessions.readContextEntry"].method, { ...input, sessionId }, hostId);
  });

  ipc.handle(contract.usage.getStatus, input => rpc.request(routes["usage.getStatus"].method, input));
  ipc.handle(contract.usage.cancel, async input => { await rpc.request(routes["usage.cancel"].method, input); });
  ipc.handle(contract.usage.getActivity, input => rpc.request(routes["usage.getActivity"].method, input));

  ipc.handle(contract.harnessStats.query, input => rpc.request(routes["harnessStats.query"].method, input));
  ipc.handle(contract.harnessStats.getStatus, () => rpc.request(routes["harnessStats.getStatus"].method, {}));
  ipc.handle(contract.harnessStats.cancel, async input => { await rpc.request(routes["harnessStats.cancel"].method, input); });

  ipc.handle(contract.harnessEvolution.overview, input => rpc.request(routes["harnessEvolution.overview"].method, input));
  ipc.handle(contract.harnessEvolution.listEdits, input => rpc.request(routes["harnessEvolution.listEdits"].method, input));
  ipc.handle(contract.harnessEvolution.getEdit, input => rpc.request(routes["harnessEvolution.getEdit"].method, { editId: input }));
  ipc.handle(contract.harnessEvolution.decide, input => rpc.request(routes["harnessEvolution.decide"].method, input));
  ipc.handle(contract.harnessEvolution.retry, input => rpc.request(routes["harnessEvolution.retry"].method, { editId: input }));
  ipc.handle(contract.harnessEvolution.history, input => rpc.request(routes["harnessEvolution.history"].method, input));
  ipc.handle(contract.harnessEvolution.runNow, () => rpc.request(routes["harnessEvolution.runNow"].method, {}));
  ipc.handle(contract.harnessEvolution.stop, async () => { await rpc.request(routes["harnessEvolution.stop"].method, {}); });
  ipc.handle(contract.harnessEvolution.lastRunSession, () => rpc.request(routes["harnessEvolution.lastRunSession"].method, {}));
  ipc.handle(contract.harnessEvolution.getSettings, () => rpc.request(routes["harnessEvolution.getSettings"].method, {}));
  ipc.handle(contract.harnessEvolution.setSettings, async input => rpc.request(routes["harnessEvolution.setSettings"].method, { ...input, expectedRevision: await revision() }));
  ipc.handle(contract.harnessEvolution.checkEnvironment, () => rpc.request(routes["harnessEvolution.checkEnvironment"].method, {}));
  ipc.handle(contract.harnessEvolution.installHarbor, input => rpc.request(routes["harnessEvolution.installHarbor"].method, input));
  ipc.handle(contract.harnessEvolution.connectEvaluationProvider, input => rpc.request(routes["harnessEvolution.connectEvaluationProvider"].method, input));
  ipc.handle(contract.harnessEvolution.disconnectEvaluationProvider, input => rpc.request(routes["harnessEvolution.disconnectEvaluationProvider"].method, input));

  ipc.handle(contract.agents.get, input => rpc.request(routes["agents.get"].method, { agentId: input }));
  ipc.handle(contract.agents.detail, input => rpc.request(routes["agents.detail"].method, { agentId: input }));
  ipc.handle(contract.agents.create, input => rpc.request(routes["agents.create"].method, input));
  ipc.handle(contract.agents.update, async input => rpc.request(routes["agents.update"].method, { ...input, expectedRevision: await revision() }));
  ipc.handle(contract.agents.promote, input => rpc.request(routes["agents.promote"].method, input));
  ipc.handle(contract.agents.previewDelete, input => rpc.request(routes["agents.previewDelete"].method, { agentId: input }));
  ipc.handle(contract.agents.delete, input => rpc.request(routes["agents.delete"].method, { agentId: input }));

  ipc.handle(contract.engines.detect, input => rpc.request(routes["engines.detect"].method, input));
  ipc.handle(contract.engines.models, input => rpc.request(routes["engines.models"].method, input));

  ipc.handle(contract.spaces.list, () => rpc.request(routes["spaces.list"].method, {}));
  ipc.handle(contract.spaces.get, input => rpc.request(routes["spaces.get"].method, { spaceId: input }));
  ipc.handle(contract.spaces.create, input => rpc.request(routes["spaces.create"].method, input));
  ipc.handle(contract.spaces.update, input => rpc.request(routes["spaces.update"].method, input));
  ipc.handle(contract.spaces.addMember, input => rpc.request(routes["spaces.addMember"].method, input));
  ipc.handle(contract.spaces.setServerMode, input => rpc.request(routes["spaces.setServerMode"].method, input));
  ipc.handle(contract.spaces.sendMember, input => rpc.request(routes["spaces.sendMember"].method, input));
  ipc.handle(contract.spaces.stopMember, input => rpc.request(routes["spaces.stopMember"].method, input));
  ipc.handle(contract.spaces.setMemberPermission, input => rpc.request(routes["spaces.setMemberPermission"].method, input));
  ipc.handle(contract.spaces.removeMember, input => rpc.request(routes["spaces.removeMember"].method, input));
  ipc.handle(contract.spaces.previewArchive, input => rpc.request(routes["spaces.previewArchive"].method, { spaceId: input }));
  ipc.handle(contract.spaces.archive, input => rpc.request(routes["spaces.archive"].method, { spaceId: input }));
  ipc.handle(contract.spaces.restore, input => rpc.request(routes["spaces.restore"].method, { spaceId: input }));
  ipc.handle(contract.spaces.previewDelete, input => rpc.request(routes["spaces.previewDelete"].method, { spaceId: input }));
  ipc.handle(contract.spaces.delete, input => rpc.request(routes["spaces.delete"].method, { spaceId: input }));
  ipc.handle(contract.spaces.messages, input => rpc.request(routes["spaces.messages"].method, input));
  ipc.handle(contract.spaces.library, input => rpc.request(routes["spaces.library"].method, { spaceId: input }));
  ipc.handle(contract.spaces.stats, input => rpc.request(routes["spaces.stats"].method, { spaceId: input }));
  ipc.handle(contract.spaces.markViewed, input => rpc.request(routes["spaces.markViewed"].method, input));
  ipc.handle(contract.spaces.dismissKeep, input => rpc.request(routes["spaces.dismissKeep"].method, input));
  ipc.handle(contract.spaces.board, input => rpc.request(routes["spaces.board"].method, { spaceId: input }));

  ipc.handle(contract.subscriptions.list, input => rpc.request(routes["subscriptions.list"].method, { spaceId: input }));
  ipc.handle(contract.subscriptions.create, async input => rpc.request(routes["subscriptions.create"].method, { ...input, expectedRevision: await revision() }));
  ipc.handle(contract.subscriptions.update, async input => rpc.request(routes["subscriptions.update"].method, { ...input, expectedRevision: await revision() }));
  ipc.handle(contract.subscriptions.delete, async input => rpc.request(routes["subscriptions.delete"].method, { ...input, expectedRevision: await revision() }));
  ipc.handle(contract.subscriptions.test, input => rpc.request(routes["subscriptions.test"].method, input));
  ipc.handle(contract.subscriptions.sources, () => rpc.request(routes["subscriptions.sources"].method, {}));
  ipc.handle(contract.subscriptions.listChannels, () => rpc.request(routes["subscriptions.listChannels"].method, {}));
  ipc.handle(contract.subscriptions.saveChannel, async input => rpc.request(routes["subscriptions.saveChannel"].method, { ...input, expectedRevision: await revision() }));
  ipc.handle(contract.subscriptions.deleteChannel, async input => rpc.request(routes["subscriptions.deleteChannel"].method, { channelId: input, expectedRevision: await revision() }));
  ipc.handle(contract.subscriptions.routeTargets, input => rpc.request(routes["subscriptions.routeTargets"].method, input));
  ipc.handle(contract.subscriptions.listProposals, input => rpc.request(routes["subscriptions.listProposals"].method, { spaceId: input }));
  ipc.handle(contract.subscriptions.decideProposal, async input => rpc.request(routes["subscriptions.decideProposal"].method, { ...input, expectedRevision: await revision() }));
  ipc.handle(contract.subscriptions.retryReply, input => rpc.request(routes["subscriptions.retryReply"].method, input));

  ipc.handle(contract.settings.readSystemPrompt, () => rpc.request(routes["settings.readSystemPrompt"].method, {}));
  ipc.handle(contract.settings.writeSystemPrompt, async input => rpc.request(routes["settings.writeSystemPrompt"].method, { ...input, expectedRevision: await revision() }));
  ipc.handle(contract.settings.updateImageGeneration, async input => rpc.request(routes["settings.updateImageGeneration"].method, { ...input, expectedRevision: await revision() }));
  ipc.handle(contract.settings.getSearchUsage, () => rpc.request(routes["settings.getSearchUsage"].method, {}));

  ipc.handle(contract.providers.setKey, async input => rpc.request(routes["providers.setKey"].method, { ...input, expectedRevision: await revision() }));
  ipc.handle(contract.providers.clearKey, async input => rpc.request(routes["providers.clearKey"].method, { ...input, expectedRevision: await revision() }));

  ipc.handle(contract.models.listUsable, input => rpc.request(routes["models.listUsable"].method, input));

  ipc.handle(contract.modelConnections.list, () => rpc.request(routes["modelConnections.list"].method, {}));
  ipc.handle(contract.modelConnections.probe, async input => {
    const method = routes["modelConnections.probe"].method;
    if (input.kind === "draft") return rpc.request(method, input);
    // 先取版本。探测期间换了密钥或地址时，更新必须冲突，不能给新连接套上旧结果。
    const expectedRevision = await revision();
    const result = await rpc.request(method, input);
    const saved = await rpc.request(routes["modelConnections.update"].method, {
      connectionId: input.connectionId, expectedRevision, probe: {
        ok: result.ok, checkedAt: result.checkedAt, ...(result.resolvedAuth ? { resolvedAuth: result.resolvedAuth } : {}),
      },
    });
    if (!saved.ok) throw new Error(saved.error.message);
    return result;
  });
  ipc.handle(contract.modelConnections.create, async input => rpc.request(routes["modelConnections.create"].method, { ...input, expectedRevision: await revision() }));
  ipc.handle(contract.modelConnections.update, async input => rpc.request(routes["modelConnections.update"].method, { ...input, expectedRevision: await revision() }));
  ipc.handle(contract.modelConnections.remove, async input => rpc.request(routes["modelConnections.remove"].method, { ...input, expectedRevision: await revision() }));
  ipc.handle(contract.modelConnections.addModels, async input => rpc.request(routes["modelConnections.addModels"].method, { ...input, expectedRevision: await revision() }));
  ipc.handle(contract.modelConnections.updateModel, async input => rpc.request(routes["modelConnections.updateModel"].method, { ...input, expectedRevision: await revision() }));
  ipc.handle(contract.modelConnections.removeModel, async input => rpc.request(routes["modelConnections.removeModel"].method, { ...input, expectedRevision: await revision() }));
  ipc.handle(contract.modelConnections.preview, input => rpc.request(routes["modelConnections.preview"].method, input));
  ipc.handle(contract.modelConnections.updatePurposes, async input => rpc.request(routes["modelConnections.updatePurposes"].method, { ...input, expectedRevision: await revision() }));
  ipc.handle(contract.modelConnections.getBalance, input => rpc.request(routes["modelConnections.getBalance"].method, input));

  ipc.handle(contract.englishLearning.getState, () => rpc.request(routes["englishLearning.getState"].method, {}));

  ipc.handle(contract.browserBridge.getStatus, () => rpc.request(routes["browserBridge.getStatus"].method, {}));
  ipc.handle(contract.browserBridge.connect, () => rpc.request(routes["browserBridge.connect"].method, {}));
  ipc.handle(contract.browserBridge.switchToBundledExtension, () => rpc.request(routes["browserBridge.switchToBundledExtension"].method, {}));
  ipc.handle(contract.browserBridge.prepareUpdate, () => rpc.request(routes["browserBridge.prepareUpdate"].method, {}));
  ipc.handle(contract.browserBridge.disconnect, () => rpc.request(routes["browserBridge.disconnect"].method, {}));
  ipc.handle(contract.browserBridge.selectInstance, input => rpc.request(routes["browserBridge.selectInstance"].method, { instanceId: input }));
  ipc.handle(contract.browserBridge.installFromRepo, () => rpc.request(routes["browserBridge.installFromRepo"].method, {}));
  ipc.handle(contract.browserBridge.installNativeHost, () => rpc.request(routes["browserBridge.installNativeHost"].method, {}));

  ipc.handle(contract.plugins.list, () => rpc.request(routes["plugins.list"].method, {}));
  ipc.handle(contract.plugins.getBundles, () => rpc.request(routes["plugins.getBundles"].method, {}));

  ipc.handle(contract.pythonRuntime.getStatus, () => rpc.request(routes["pythonRuntime.getStatus"].method, {}));
  ipc.handle(contract.pythonRuntime.installExtension, () => rpc.request(routes["pythonRuntime.installExtension"].method, {}));

  ipc.handle(contract.skills.list, input => rpc.request(routes["skills.list"].method, input));
  ipc.handle(contract.skills.uninstall, input => rpc.request(routes["skills.uninstall"].method, input));

  ipc.handle(contract.hosts.list, () => rpc.request(routes["hosts.list"].method, {}));
  ipc.handle(contract.hosts.cancelPairing, async input => { await rpc.request(routes["hosts.cancelPairing"].method, input); });
  ipc.handle(contract.hosts.remove, async input => {
    const host = (await rpc.request("hosts.list", {})).find(item => item.id === input);
    await rpc.request(routes["hosts.remove"].method, { connectionId: input, expectedRevision: await revision() });
    if (host) await cache.remove(host.hostId);
  });
  ipc.handle(contract.hosts.reconnect, async input => { await rpc.request(routes["hosts.reconnect"].method, { connectionId: input }); });
  ipc.handle(contract.hosts.handList, () => rpc.request(routes["hosts.handList"].method, {}));
  ipc.handle(contract.hosts.setHandEnabled, async input => { await rpc.request(routes["hosts.setHandEnabled"].method, { ...input, expectedRevision: await revision() }); });
  ipc.handle(contract.hosts.addByCode, async input => rpc.request(routes["hosts.addByCode"].method, { ...input, expectedRevision: await revision() }));
  ipc.handle(contract.hosts.sshHosts, () => rpc.request(routes["hosts.sshHosts"].method, {}));
  ipc.handle(contract.hosts.modelSources, () => rpc.request(routes["hosts.modelSources"].method, {}));
}
