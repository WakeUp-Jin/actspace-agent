import { enginePaths } from "../engine-paths";
import { attachmentDialogFilters } from "../runtime-v2/attachment-dialog-filters";
import { randomUUID } from "node:crypto";
import { resolve as resolvePath } from "node:path";
import { dialog, nativeImage, shell, type BrowserWindow, type OpenDialogOptions, type OpenDialogReturnValue } from "electron";
import { spawn } from "node:child_process";
import type { AppDataRoots } from "../app-paths";
import { type IpcRegistrar } from "../ipc/registry";
import { desktopBridgeContract as contract } from "@actspace/shared/desktop-bridge";
import { showArtifactContextMenu, showResolvedArtifactContextMenu } from "../artifact-context-menu-service";
import { importComposerImage } from "../composer-attachment-service";
import type { LocalUpdateService } from "../local-update-service";
import type { QuickOpenShortcutController } from "../quick-open-shortcut-controller";
import { listWorkspaceOpenTools, loadNativeAppIcon, openWorkspaceInTool } from "../workspace-open-service";
import { openSessionAttachment } from "../session-attachment-service";
import { openInCursor } from "../platform-actions";
import { listWorkspaceFileApplications, openWorkspaceFile } from "../file-applications-service";
import { sessionRef } from "../remote-hosts/session-router";
import type { RemoteArtifacts } from "../remote-hosts/artifacts";
import type { DesktopRpc } from "../service";
import type { ClientSettings } from "../client-settings";
import type { StartupTheme } from "../startup-theme";
import { saveMarkdown } from "../transfers";
import { RUNTIME_FIXED_RENDERER_CHANNELS } from "@actspace/shared/runtime-v2";

export type NativeOptions = {
  rpc: DesktopRpc; settings: ClientSettings; roots: AppDataRoots; quickOpen: QuickOpenShortcutController;
  localUpdate: LocalUpdateService; theme: Pick<StartupTheme, "set">; getMainWindow(): BrowserWindow | undefined;
};
export function registerNative(ipc: IpcRegistrar, options: NativeOptions, files: RemoteArtifacts) {
  const { rpc, settings, getMainWindow } = options;
  let pendingQuickOpen = false;
  ipc.handle(contract.quickOpen.consume, () => {
    if (!pendingQuickOpen) return null;
    pendingQuickOpen = false;
    return { requestedAt: new Date().toISOString() };
  });
  ipc.handle(contract.quickOpen.getShortcutStatus, () => options.quickOpen.getStatus());
  ipc.handle(contract.quickOpen.updateShortcut, async (input) => {
    const current = settings.shortcuts.quickOpen;
    const next = { ...current, ...input, accelerator: input.accelerator?.trim() || current.accelerator };
    const result = await options.quickOpen.update(current, next, async () => { await settings.changeLocal({ shortcuts: { quickOpen: next } }); return settings.legacy(); });
    return result.ok ? result : { ...result, settings: await settings.legacy() };
  });

  ipc.on(contract.appearance.setNativeTheme, (mode) => {
    if (mode === "light" || mode === "dark" || mode === "system") options.theme.set(mode);
  });

  ipc.handle(contract.browserBridge.selectSourceExtension, async () => {
    const result = await showOpenDialog(options.getMainWindow(), { title: "选择 actspace 源码目录（需包含 browser-bridge/）", properties: ["openDirectory"] });
    if (result.canceled || !result.filePaths[0]) return { ok: true as const, canceled: true };
    return rpc.request("browserBridge.selectSourceExtension", { path: result.filePaths[0] });
  });
  ipc.handle(contract.browserBridge.openExtensions, async () => {
    if (process.platform === "darwin") {
      return new Promise<{ ok: boolean; error?: string }>((resolve) => {
        const child = spawn("open", ["-a", "Google Chrome", "chrome://extensions"], { stdio: "ignore" });
        child.once("error", (error) => resolve({ ok: false, error: error.message }));
        child.once("exit", (code) => resolve(code === 0 ? { ok: true } : { ok: false, error: "Chrome 扩展页未能打开。" }));
      });
    }
    return { ok: false as const, error: "请在 Chrome 地址栏打开 chrome://extensions。" };
  });
  let pickedParentDirectory: string | null = null;
  ipc.handle(contract.dialogs.selectFiles, async (input = {}) => {
    const result = await showOpenDialog(options.getMainWindow(), {
      properties: ["openFile", "multiSelections"],
      filters: attachmentDialogFilters(input),
    });
    const attachments = await Promise.all(result.filePaths.map(async (path) => {
      const image = /\.(png|jpe?g|webp|gif)$/i.test(path);
      return {
        id: `att_${randomUUID()}`,
        kind: image ? "image" as const : "file" as const,
        path,
        name: path.split(/[\\/]/).at(-1) ?? path,
        ...(image ? { previewUrl: await imagePreviewDataUrl(path) } : {}),
      };
    }));
    return { canceled: result.canceled, attachments };
  });
  ipc.handle(contract.dialogs.selectImages, async () => {
    const result = await showOpenDialog(options.getMainWindow(), {
      properties: ["openFile", "multiSelections"],
      filters: [{ name: "Images", extensions: ["png", "jpg", "jpeg", "webp", "gif"] }],
    });
    const images = await Promise.all(result.filePaths.map(async (path) => ({
      id: `att_${randomUUID()}`,
      kind: "image" as const,
      path,
      name: path.split(/[\\/]/).at(-1) ?? path,
      previewUrl: await imagePreviewDataUrl(path),
    })));
    return { canceled: result.canceled, attachments: images };
  });
  ipc.handle(contract.dialogs.importComposerImage, (input) => importComposerImage(input, options.roots.desktopRoot, imagePreviewDataUrl));
  ipc.handle(contract.dialogs.selectWorkspaceDirectory, async (input = {}) => {
    const result = await showOpenDialog(options.getMainWindow(), { properties: ["openDirectory"] });
    if (result.canceled || !result.filePaths[0]) return { canceled: true };
    if (!input.registerWorkspace) {
      pickedParentDirectory = resolvePath(result.filePaths[0]);
      return { canceled: false, workspaceRoot: result.filePaths[0] };
    }
    const registered = await rpc.request("workspaces.register", { workspaceRoot: result.filePaths[0] });
    return { canceled: false, workspaceRoot: registered.workspaceRoot };
  });
  ipc.handle(contract.workspaces.createFolder, async input => {
    if (!pickedParentDirectory || resolvePath(input.parentRoot) !== pickedParentDirectory) return { ok: false as const, error: "请重新选择父目录" };
    const result = await rpc.request("workspaces.createFolder", { ...input, parentRoot: pickedParentDirectory });
    if (result.ok) pickedParentDirectory = null;
    return result;
  });
  ipc.handle(contract.skills.install, async () => {
    const result = await showOpenDialog(options.getMainWindow(), { title: "选择 Skill 目录（需包含 SKILL.md）", properties: ["openDirectory"] });
    if (result.canceled || !result.filePaths[0]) return { ok: false as const, canceled: true };
    return rpc.request("skills.install", { path: result.filePaths[0] });
  });
  const paths = enginePaths(options.roots.desktopRoot, async engine => {
    const label = engine === "codex" ? "Codex" : "Claude Code";
    const result = await showOpenDialog(getMainWindow(), {
      title: `选择 ${label} 可执行文件`,
      message: "将运行所选文件检查版本，请只选择可信的程序。",
      buttonLabel: "验证并使用",
      // macOS otherwise returns the target of a symlink: `bin/codex` becomes `codex.js`, which cannot find its Node,
      // and a versioned target disappears with the next upgrade.
      properties: ["openFile", "showHiddenFiles", "noResolveAliases"],
      ...(process.platform === "win32" ? { filters: [{ name: "可执行文件", extensions: ["exe"] }] } : {}),
    });
    return result.canceled ? undefined : result.filePaths[0];
  });
  ipc.handle(contract.engines.getPath, paths.get);
  ipc.handle(contract.engines.selectPath, paths.select);
  ipc.handle(contract.engines.resetPath, paths.reset);

  ipc.handle(contract.updates.getState, () => options.localUpdate.getState());
  ipc.handle(contract.updates.selectSource, async () => {
    const result = await showOpenDialog(options.getMainWindow(), { title: "选择 actspace 源码目录", properties: ["openDirectory"] });
    if (result.canceled || !result.filePaths[0]) return { canceled: true, state: await options.localUpdate.getState() };
    return { canceled: false, state: await options.localUpdate.setSourceRoot(result.filePaths[0]) };
  });
  ipc.handle(contract.updates.start, () => options.localUpdate.start());


  ipc.handle(contract.browserBridge.revealExtensionDirectory, async () => {
    const { path } = await rpc.request("browserBridge.extensionDirectory", {});
    shell.showItemInFolder(path);
    return { ok: true as const };
  });
  ipc.handle(contract.workspaces.openInIde, async input => {
    const { path } = await rpc.request("workspaces.resolvePath", input);
    try { await openInCursor(path); return { ok: true as const }; }
    catch { return { ok: false as const, error: "open_failed" as const }; }
  });
  ipc.handle(contract.workspaces.listFileApplications, input => listWorkspaceFileApplications(input));
  ipc.handle(contract.workspaces.openFile, input => openWorkspaceFile(input, rpc));
  ipc.handle(contract.workspaces.listOpenTools, () => listWorkspaceOpenTools(undefined, loadNativeAppIcon));
  ipc.handle(contract.sessions.openAttachment, input => openSessionAttachment(input, rpc));
  ipc.handle(contract.workspaces.openInTool, async input => {
    const { workspaceRoot, relativePath } = input;
    const { path } = await rpc.request("workspaces.resolvePath", { workspaceRoot, relativePath });
    return openWorkspaceInTool(input, options.roots, path);
  });
  ipc.handle(contract.workspaces.writeMarkdownFile, input => saveMarkdown(rpc, input));
  ipc.handle(contract.dialogs.showArtifactContextMenu, async input => {
    if (input.kind === "workspace_file") return showArtifactContextMenu(input, rpc, getMainWindow());
    const ref = sessionRef(input.sessionId), artifactId = input.artifactPath;
    if (ref.hostId) return files.menu(ref, artifactId);
    const { path } = await rpc.request("artifacts.resolvePath", { sessionId: ref.sessionId, artifactId });
    const { size, dataUrl } = await files.preview(ref, artifactId);
    if (!dataUrl) return { shown: false, error: "invalid_target" as const };
    return showResolvedArtifactContextMenu({ path, kind: input.kind, size, sessionImageDataUrl: dataUrl }, getMainWindow());
  });
  ipc.handle(contract.sessions.revealSubagentRecord, async input => {
    if (sessionRef(input.sessionId).hostId) return { ok: false };
    shell.showItemInFolder((await rpc.request("sessions.subagentRecordPath", input)).path);
    return { ok: true as const };
  });
  ipc.handle(contract.spaces.revealLibraryFile, async input => {
    const result = await rpc.request("spaces.libraryFilePath", input);
    if (!result.ok) return result;
    shell.showItemInFolder(result.value.path);
    return { ok: true as const, value: undefined };
  });
  return () => {
    pendingQuickOpen = true;
    getMainWindow()?.webContents.send(RUNTIME_FIXED_RENDERER_CHANNELS.quickOpenRequested);
  };
}
async function imagePreviewDataUrl(path: string): Promise<string | undefined> {
  try {
    const image = nativeImage.createFromPath(path);
    return image.isEmpty() ? undefined : image.toDataURL();
  } catch {
    return undefined;
  }
}

function showOpenDialog(window: BrowserWindow | undefined, dialogOptions: OpenDialogOptions): Promise<OpenDialogReturnValue> {
  return window === undefined ? dialog.showOpenDialog(dialogOptions) : dialog.showOpenDialog(window, dialogOptions);
}
