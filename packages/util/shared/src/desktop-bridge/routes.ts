import type { HostBridgeEventKind, HostMethod, SessionTopicEvent } from "../host-protocol";
import type { DesktopBridgeContract } from "./contract";

type Bridge = DesktopBridgeContract;
export type DesktopBridgeMember = {
  [D in keyof Bridge]: `${D}.${keyof Bridge[D] & string}`
}[keyof Bridge];
type SessionKinds = readonly SessionTopicEvent["kind"][];
type Methods = readonly [HostMethod, ...HostMethod[]];
type ElectronAction =
  | "bootstrap" | "restartService" | "chooseWorkspace" | "imagePreview" | "contextMenu"
  | "openFile" | "openTool" | "openIde" | "reveal" | "chooseDirectory"
  | "mergeSettings" | "saveSettings" | "rememberTarget" | "stopAudio" | "playAudio"
  | "activateSession" | "preview" | "saveAs";
type Route<P extends DesktopBridgeMember> =
  P extends `${infer D extends keyof Bridge}.${infer K}` ? K extends keyof Bridge[D] ?
    Bridge[D][K] extends { kind: "local" } ? { kind: "preload" }
    : Bridge[D][K] extends { kind: "event" } ?
      K extends HostBridgeEventKind ? { kind: "hostEvent"; event: K }
      : K extends "agentStream" | "sessionLive" ? { kind: "sessionEvent"; events: SessionKinds }
      : { kind: "electron" }
    : { kind: "electron" }
      | { kind: "host"; method: P & HostMethod }
      | { kind: "adapter"; methods: Methods }
      | { kind: "split"; client: ElectronAction; methods: Methods }
    : never : never;
export type DesktopBridgeRouteMap = { readonly [P in DesktopBridgeMember]: Route<P> };

const electron = { kind: "electron" } as const;
const preload = { kind: "preload" } as const;
function host<M extends HostMethod>(method: M) { return { kind: "host", method } as const; }
function adapter<const T extends Methods>(...methods: T) { return { kind: "adapter", methods } as const; }
function split<A extends ElectronAction, const T extends Methods>(client: A, ...methods: T) {
  return { kind: "split", client, methods } as const;
}
function hostEvent<K extends HostBridgeEventKind>(event: K) { return { kind: "hostEvent", event } as const; }

const sessionEvents = {
  kind: "sessionEvent", events: ["live", "tasks", "projection", "approvals", "session-changed", "resync-required"],
} as const;
const upload = ["uploads.begin", "uploads.status", "uploads.write", "uploads.finish", "uploads.abort"] as const;
const artifact = ["artifacts.describe", "artifacts.read"] as const;
const observe = ["sessions.observe", "sessions.unobserve", "sessions.output"] as const;

/**
 * Every key names one renderer member. host = same-name invoke (see HOST_METHOD_SPECS
 * for scalar fields and version checks). adapter = translate to existing protocol.
 * split = the named client action plus service work. methods lists dependencies,
 * not an instruction to call all of them. Remote targets use the targetHostId envelope.
 */
export const desktopBridgeRoutes = Object.freeze({
  "app.getBootstrapState": split("bootstrap", "host.hello", "recovery.status"),
  // V1 has one caller, the plugin restart button. App updates own their native relaunch.
  "app.relaunch": split("restartService", "host.restart"),
  "app.getLocalServiceNotice": electron,
  "app.retryLocalService": electron,
  "resourceMonitor.watch": electron,
  "resourceMonitor.copySnapshot": electron,
  "resourceMonitor.setFloatLayout": electron,
  "resourceMonitor.closeFloat": electron,

  "tasks.command": adapter("tasks.command"),
  "tasks.submit": adapter("tasks.submit", "tasks.lookup", ...artifact, ...upload),
  "tasks.abort": adapter("tasks.command"),
  "tasks.listBackground": adapter("sessions.panel"),
  "tasks.readBackgroundOutput": host("tasks.readBackgroundOutput"),
  "tasks.stopBackground": host("tasks.stopBackground"),
  "approvals.submit": adapter("approvals.decide"),
  "approvals.listPending": adapter("approvals.list", "sessions.tool"),

  "dialogs.selectFiles": electron,
  "dialogs.selectImages": electron,
  "dialogs.selectWorkspaceDirectory": split("chooseWorkspace", "workspaces.register"),
  "dialogs.importComposerImage": split("imagePreview", ...upload),
  "dialogs.showArtifactContextMenu": split("contextMenu", "workspaces.resolvePath", "workspaces.statFile",
    "workspaces.readTextChunk", "artifacts.resolvePath", ...artifact),
  "dialogs.getPathForFile": preload,
  "workspaces.list": host("workspaces.list"),
  "workspaces.openInIde": split("openIde", "workspaces.resolvePath"),
  "workspaces.setVisibility": host("workspaces.setVisibility"),
  "workspaces.getGitContext": host("workspaces.getGitContext"),
  "workspaces.createFolder": host("workspaces.createFolder"),
  "workspaces.listMarkdownFiles": host("workspaces.listMarkdownFiles"),
  "workspaces.readFile": host("workspaces.readFile"),
  "workspaces.statFile": host("workspaces.statFile"),
  "workspaces.writeMarkdownFile": adapter("workspaces.writeMarkdownFile", "workspaces.beginMarkdownWrite",
    "workspaces.writeMarkdownChunk", "workspaces.abortMarkdownWrite"),
  "workspaces.listFileApplications": electron,
  "workspaces.openFile": split("openFile", "workspaces.resolvePath"),
  "workspaces.getEnvironment": host("workspaces.getEnvironment"),
  "workspaces.createBranch": host("workspaces.createBranch"),
  "workspaces.switchBranch": host("workspaces.switchBranch"),
  "workspaces.commit": host("workspaces.commit"),
  "workspaces.push": host("workspaces.push"),
  "workspaces.commitAndPush": host("workspaces.commitAndPush"),
  "workspaces.listOpenTools": electron,
  "workspaces.openInTool": split("openTool", "workspaces.resolvePath"),
  "review.getSnapshot": host("review.getSnapshot"),
  "review.refreshSnapshot": host("review.refreshSnapshot"),
  "review.getFileDiffs": host("review.getFileDiffs"),
  "review.getFileContents": host("review.getFileContents"),
  "review.listBranches": host("review.listBranches"),
  "review.listCommits": host("review.listCommits"),

  "sessions.listPage": adapter("sessions.browse"),
  "sessions.list": adapter("sessions.list"),
  "sessions.get": adapter("sessions.page"),
  "sessions.getPage": adapter("sessions.page"),
  "sessions.getProjectionSnapshot": adapter("sessions.page"),
  "sessions.getObservation": adapter("sessions.page"),
  "sessions.getToolDetail": adapter("sessions.tool"),
  "sessions.getPreview": host("sessions.getPreview"),
  "sessions.getSubagents": adapter("sessions.panel"),
  "sessions.getSubAgentTranscript": adapter("sessions.page"),
  // Reuse a live subscription, otherwise acquire a temporary one and release it after paging.
  "sessions.liveOutput": adapter("sessions.observe", "sessions.output", "sessions.unobserve"),
  "sessions.interruptSubagent": host("sessions.interruptSubagent"),
  "sessions.revealSubagentRecord": split("reveal", "sessions.subagentRecordPath"),
  "sessions.openAttachment": split("openFile", "artifacts.describe", "artifacts.resolvePath"),
  "sessions.create": adapter("sessions.create", "sessions.page"),
  "sessions.fork": adapter("sessions.fork", "sessions.page"),
  "sessions.openSideChat": host("sessions.openSideChat"),
  "sessions.listSideChats": host("sessions.listSideChats"),
  "sessions.pin": adapter("sessions.update"),
  "sessions.rename": adapter("sessions.update"),
  "sessions.setWorkspace": host("sessions.setWorkspace"),
  "sessions.setPermissionMode": adapter("sessions.update"),
  "sessions.setAgentMode": adapter("sessions.update"),
  "sessions.archive": adapter("sessions.update"),
  "sessions.archiveMany": host("sessions.archiveMany"),
  "sessions.setObserved": adapter(...observe),
  "sessions.describeContextPanel": host("sessions.describeContextPanel"),
  "sessions.listContextPaths": host("sessions.listContextPaths"),
  "sessions.listContextEntries": host("sessions.listContextEntries"),
  "sessions.readContextEntry": host("sessions.readContextEntry"),
  "sessions.readArtifact": adapter(...artifact),

  "usage.getStatus": host("usage.getStatus"),
  "usage.cancel": host("usage.cancel"),
  "usage.getActivity": host("usage.getActivity"),
  "harnessStats.query": host("harnessStats.query"),
  "harnessStats.getStatus": host("harnessStats.getStatus"),
  "harnessStats.cancel": host("harnessStats.cancel"),
  "harnessEvolution.overview": host("harnessEvolution.overview"),
  "harnessEvolution.listEdits": host("harnessEvolution.listEdits"),
  "harnessEvolution.getEdit": host("harnessEvolution.getEdit"),
  "harnessEvolution.decide": host("harnessEvolution.decide"),
  "harnessEvolution.retry": host("harnessEvolution.retry"),
  "harnessEvolution.history": host("harnessEvolution.history"),
  "harnessEvolution.runNow": host("harnessEvolution.runNow"),
  "harnessEvolution.stop": host("harnessEvolution.stop"),
  "harnessEvolution.lastRunSession": host("harnessEvolution.lastRunSession"),
  "harnessEvolution.getSettings": host("harnessEvolution.getSettings"),
  "harnessEvolution.setSettings": host("harnessEvolution.setSettings"),
  "harnessEvolution.checkEnvironment": host("harnessEvolution.checkEnvironment"),
  "harnessEvolution.installHarbor": host("harnessEvolution.installHarbor"),
  "harnessEvolution.connectEvaluationProvider": host("harnessEvolution.connectEvaluationProvider"),
  "harnessEvolution.disconnectEvaluationProvider": host("harnessEvolution.disconnectEvaluationProvider"),

  "agents.list": adapter("agents.list"),
  "agents.get": host("agents.get"),
  "agents.detail": host("agents.detail"),
  "agents.create": host("agents.create"),
  "agents.update": host("agents.update"),
  "agents.promote": host("agents.promote"),
  "agents.previewDelete": host("agents.previewDelete"),
  "agents.delete": host("agents.delete"),
  "agents.watch": adapter("agents.watch"),
  "engines.getPath": electron,
  "engines.selectPath": electron,
  "engines.resetPath": electron,
  "engines.detect": host("engines.detect"),
  "engines.models": host("engines.models"),
  "spaces.list": host("spaces.list"),
  "spaces.get": host("spaces.get"),
  "spaces.create": host("spaces.create"),
  "spaces.update": host("spaces.update"),
  "spaces.addMember": host("spaces.addMember"),
  "spaces.setServerMode": host("spaces.setServerMode"),
  "spaces.sendMember": host("spaces.sendMember"),
  "spaces.stopMember": host("spaces.stopMember"),
  "spaces.setMemberPermission": host("spaces.setMemberPermission"),
  "spaces.removeMember": host("spaces.removeMember"),
  "spaces.previewArchive": host("spaces.previewArchive"),
  "spaces.archive": host("spaces.archive"),
  "spaces.restore": host("spaces.restore"),
  "spaces.previewDelete": host("spaces.previewDelete"),
  "spaces.delete": host("spaces.delete"),
  "spaces.messages": host("spaces.messages"),
  "spaces.library": host("spaces.library"),
  "spaces.stats": host("spaces.stats"),
  "spaces.revealLibraryFile": split("reveal", "spaces.libraryFilePath"),
  "spaces.markViewed": host("spaces.markViewed"),
  "spaces.dismissKeep": host("spaces.dismissKeep"),
  "spaces.board": host("spaces.board"),
  "spaces.watchList": host("spaces.watchList"),
  "spaces.observe": host("spaces.observe"),
  "spaces.unobserve": host("spaces.unobserve"),

  "subscriptions.list": host("subscriptions.list"),
  "subscriptions.create": host("subscriptions.create"),
  "subscriptions.update": host("subscriptions.update"),
  "subscriptions.delete": host("subscriptions.delete"),
  "subscriptions.test": host("subscriptions.test"),
  "subscriptions.sources": host("subscriptions.sources"),
  "subscriptions.listChannels": host("subscriptions.listChannels"),
  "subscriptions.saveChannel": host("subscriptions.saveChannel"),
  "subscriptions.deleteChannel": host("subscriptions.deleteChannel"),
  "subscriptions.routeTargets": host("subscriptions.routeTargets"),
  "subscriptions.listProposals": host("subscriptions.listProposals"),
  "subscriptions.decideProposal": host("subscriptions.decideProposal"),
  "subscriptions.retryReply": host("subscriptions.retryReply"),

  "settings.get": split("mergeSettings", "settings.get"),
  "settings.update": split("saveSettings", "settings.update"),
  "settings.getV4": split("mergeSettings", "settings.getV4"),
  "settings.updateV4": split("saveSettings", "settings.updateV4", "recovery.disable"),
  "settings.readSystemPrompt": host("settings.readSystemPrompt"),
  "settings.writeSystemPrompt": host("settings.writeSystemPrompt"),
  "settings.updateImageGeneration": host("settings.updateImageGeneration"),
  "settings.getSearchUsage": host("settings.getSearchUsage"),
  "quickOpen.consume": electron,
  "quickOpen.getShortcutStatus": electron,
  "quickOpen.updateShortcut": electron,
  "providers.setKey": host("providers.setKey"),
  "providers.clearKey": host("providers.clearKey"),
  "models.listUsable": host("models.listUsable"),
  "modelConnections.list": host("modelConnections.list"),
  "modelConnections.probe": host("modelConnections.probe"),
  "modelConnections.create": host("modelConnections.create"),
  "modelConnections.update": host("modelConnections.update"),
  "modelConnections.remove": host("modelConnections.remove"),
  "modelConnections.addModels": host("modelConnections.addModels"),
  "modelConnections.updateModel": host("modelConnections.updateModel"),
  "modelConnections.removeModel": host("modelConnections.removeModel"),
  "modelConnections.preview": host("modelConnections.preview"),
  "modelConnections.updatePurposes": host("modelConnections.updatePurposes"),
  "modelConnections.getBalance": host("modelConnections.getBalance"),

  "englishLearning.getState": host("englishLearning.getState"),
  "englishLearning.setTarget": split("rememberTarget", "englishLearning.setTarget"),
  "englishLearning.stopSpeech": split("stopAudio", "englishLearning.stopSpeech", "englishLearning.finishSpeech"),
  "englishLearning.previewSpeech": split("playAudio", "englishLearning.previewSpeech", "englishLearning.readSpeech", "englishLearning.finishSpeech"),
  "browserBridge.getStatus": host("browserBridge.getStatus"),
  "browserBridge.connect": host("browserBridge.connect"),
  "browserBridge.selectSourceExtension": split("chooseDirectory", "browserBridge.selectSourceExtension"),
  "browserBridge.switchToBundledExtension": host("browserBridge.switchToBundledExtension"),
  "browserBridge.prepareUpdate": host("browserBridge.prepareUpdate"),
  "browserBridge.disconnect": host("browserBridge.disconnect"),
  "browserBridge.selectInstance": host("browserBridge.selectInstance"),
  "browserBridge.openExtensions": electron,
  "browserBridge.revealExtensionDirectory": split("reveal", "browserBridge.extensionDirectory"),
  "browserBridge.installFromRepo": host("browserBridge.installFromRepo"),
  "browserBridge.installNativeHost": host("browserBridge.installNativeHost"),
  "computerUse.permissions": host("computerUse.permissions"),
  "computerUse.resetApplications": host("computerUse.resetApplications"),
  "computerUse.applicationRequest": host("computerUse.applicationRequest"),
  "computerUse.decideApplication": host("computerUse.decideApplication"),
  "computerUse.getState": host("computerUse.getState"),
  "computerUse.select": host("computerUse.select"),
  "computerUse.pause": host("computerUse.pause"),
  "computerUse.resume": host("computerUse.resume"),
  "computerUse.stop": host("computerUse.stop"),
  "plugins.list": host("plugins.list"),
  "plugins.getBundles": host("plugins.getBundles"),
  "plugins.setBundleEnabled": adapter("plugins.setBundleEnabled", "recovery.disable"),
  "pythonRuntime.getStatus": host("pythonRuntime.getStatus"),
  "pythonRuntime.installExtension": host("pythonRuntime.installExtension"),
  "skills.list": host("skills.list"),
  "skills.install": split("chooseDirectory", "skills.install"),
  "skills.uninstall": host("skills.uninstall"),
  "updates.getState": electron,
  "updates.selectSource": electron,
  "updates.start": electron,
  "appearance.setUiZoom": preload,
  "appearance.setNativeTheme": electron,

  "hosts.list": host("hosts.list"),
  "hosts.cancelPairing": host("hosts.cancelPairing"),
  "hosts.remove": host("hosts.remove"),
  "hosts.reconnect": host("hosts.reconnect"),
  "hosts.activate": split("activateSession", ...observe),
  "hosts.call": adapter(...observe, "host.observe", "host.unobserve", "host.describe"),
  "hosts.preview": split("preview", ...artifact),
  "hosts.download": split("saveAs", ...artifact),
  "hosts.handList": host("hosts.handList"),
  "hosts.setHandEnabled": host("hosts.setHandEnabled"),
  "hosts.addByCode": host("hosts.addByCode"),
  "hosts.sshHosts": host("hosts.sshHosts"),
  "hosts.modelSources": host("hosts.modelSources"),
  "hosts.setModel": adapter("modelConnections.applyRemote"),

  "events.agentStream": sessionEvents,
  "events.sessionLive": sessionEvents,
  "events.reviewChanged": hostEvent("reviewChanged"),
  "events.harnessEvolutionChanged": hostEvent("harnessEvolutionChanged"),
  "events.agentsChanged": hostEvent("agentsChanged"),
  "events.spacesChanged": hostEvent("spacesChanged"),
  "events.spaceChanged": hostEvent("spaceChanged"),
  "events.settingsChanged": hostEvent("settingsChanged"),
  "events.quickOpenRequested": electron,
  "events.localServiceNoticeChanged": electron,
  "events.englishLearningStateChanged": hostEvent("englishLearningStateChanged"),
  "events.shuttingDown": electron,
  "events.hostsChanged": hostEvent("hostsChanged"),
  "events.hostPairingProgress": hostEvent("hostPairingProgress"),
  "events.hostModelProgress": hostEvent("hostModelProgress"),
  "events.hostHandsChanged": hostEvent("hostHandsChanged"),
  "events.hostEvent": hostEvent("hostEvent"),
  "events.hostUploadProgress": hostEvent("hostUploadProgress"),
  "events.resourceSample": electron,
  "events.resourceFloatState": electron,
} as const satisfies DesktopBridgeRouteMap);
