import { clipboard, ClipboardItem, Menu, nativeImage, shell, type BrowserWindow, type MenuItemConstructorOptions } from "electron";
import type { ArtifactContextMenuInput, ArtifactContextMenuResult } from "@actspace/shared";
import type { DesktopRpc } from "./service";
import { readChunks } from "./transfers";
import { openInCursor } from "./platform-actions";
import { revealFileLabel } from "../file-manager";
import { listOpenWithChoices, openResolvedFile, type FileApplicationsDeps } from "./file-applications-service";

export type ResolvedArtifactContextTarget = {
  path: string;
  kind: ArtifactContextMenuInput["kind"];
  size: number;
  read?: () => Promise<Buffer>;
  sessionImageDataUrl?: string;
};

const MAX_COPY_TEXT_BYTES = 2 * 1024 * 1024;

export async function resolveArtifactContextTarget(input: ArtifactContextMenuInput, rpc: DesktopRpc): Promise<ResolvedArtifactContextTarget | null> {
  if (input.kind !== "workspace_file") return null;
  const { workspaceRoot, relativePath } = input;
  const target = { workspaceRoot, relativePath };
  const { path } = await rpc.request("workspaces.resolvePath", target);
  const info = await rpc.request("workspaces.statFile", target);
  if (info.error) return null;
  const size = info.size;
  return { path, kind: input.kind, size, read: () => readChunks(size, MAX_COPY_TEXT_BYTES,
    (offset, length) => rpc.request("workspaces.readTextChunk", { ...target, offset, length })) };
}

function runMenuAction(label: string, action: () => void | Promise<void>): void {
  void Promise.resolve(action()).catch((error) => {
    console.error(`[artifact-context-menu] ${label} failed`, error);
  });
}

type OpenWithChoices = Awaited<ReturnType<typeof listOpenWithChoices>>;

function openWithItem(path: string, choices: OpenWithChoices, deps: FileApplicationsDeps): MenuItemConstructorOptions {
  if (choices.length === 0) {
    return {
      label: "用默认应用打开",
      click: () => runMenuAction("open with default app", async () => {
        const error = await shell.openPath(path);
        if (error) throw new Error(error);
      }),
    };
  }
  return {
    label: "打开方式",
    submenu: choices.map((app) => ({
      label: app.default ? `${app.name}（默认）` : app.name,
      type: "checkbox" as const,
      checked: app.current,
      ...(app.iconDataUrl ? { icon: nativeImage.createFromDataURL(app.iconDataUrl).resize({ width: 16, height: 16 }) } : {}),
      click: () => runMenuAction("open with application", async () => {
        const result = await openResolvedFile(path, { action: "open", applicationId: app.id }, deps);
        if (!result.ok) throw new Error(result.message);
      }),
    })),
  };
}

export function createArtifactContextMenuTemplate(
  target: ResolvedArtifactContextTarget,
  choices: OpenWithChoices = [],
  deps: FileApplicationsDeps = {},
): MenuItemConstructorOptions[] {
  const copyArtifact = target.kind === "session_image"
    ? {
        label: "复制图片",
        click: () => runMenuAction("copy image", async () => {
          const image = nativeImage.createFromDataURL(target.sessionImageDataUrl ?? "");
          if (image.isEmpty()) return;
          await clipboard.write([new ClipboardItem({ "image/png": new Blob([new Uint8Array(image.toPNG())]) })]);
        }),
      }
    : {
        label: "复制文件内容",
        enabled: target.size <= MAX_COPY_TEXT_BYTES,
        click: () => runMenuAction("copy file contents", async () => {
          if (!target.read) throw new Error("文件不可读");
          const bytes = await target.read();
          if (bytes.includes(0)) throw new Error("binary files cannot be copied as text");
          await clipboard.writeText(bytes.toString("utf8"));
        }),
      };

  return [
    {
      label: "在 Cursor 中打开",
      click: () => runMenuAction("open in Cursor", () => openInCursor(target.path)),
    },
    openWithItem(target.path, choices, deps),
    { type: "separator" },
    {
      label: "复制路径",
      click: () => runMenuAction("copy path", () => clipboard.writeText(target.path)),
    },
    copyArtifact,
    {
      label: revealFileLabel(process.platform),
      click: () => shell.showItemInFolder(target.path),
    },
  ];
}

export async function showArtifactContextMenu(
  input: ArtifactContextMenuInput,
  roots: DesktopRpc,
  window?: BrowserWindow,
  deps: FileApplicationsDeps = {},
): Promise<ArtifactContextMenuResult> {
  const target = await resolveArtifactContextTarget(input, roots);
  if (!target) return { shown: false, error: "invalid_target" };

  // 查询关联应用失败时菜单退回「用默认应用打开」。
  const choices = await listOpenWithChoices(target.path, deps).catch(() => []);
  return showResolvedArtifactContextMenu(target, window, choices, deps);
}

export function showResolvedArtifactContextMenu(
  target: ResolvedArtifactContextTarget,
  window?: BrowserWindow,
  choices?: OpenWithChoices,
  deps?: FileApplicationsDeps,
): ArtifactContextMenuResult {
  Menu.buildFromTemplate(createArtifactContextMenuTemplate(target, choices, deps)).popup({ window });
  return { shown: true };
}
