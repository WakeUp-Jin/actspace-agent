import { clipboard, ClipboardItem, Menu, nativeImage, shell, type BrowserWindow, type MenuItemConstructorOptions } from "electron";
import type { ArtifactContextMenuInput, ArtifactContextMenuResult } from "@actspace/shared";
import type { DesktopRpc } from "./service";
import { readChunks } from "./transfers";
import { openInCursor } from "./platform-actions";
import { revealFileLabel } from "../file-manager";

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

export function createArtifactContextMenuTemplate(
  target: ResolvedArtifactContextTarget,
): MenuItemConstructorOptions[] {
  const copyArtifact = target.kind === "session_image"
    ? {
        label: "Copy image",
        click: () => runMenuAction("copy image", async () => {
          const image = nativeImage.createFromDataURL(target.sessionImageDataUrl ?? "");
          if (image.isEmpty()) return;
          await clipboard.write([new ClipboardItem({ "image/png": new Blob([new Uint8Array(image.toPNG())]) })]);
        }),
      }
    : {
        label: "Copy file contents",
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
      label: "Open in Cursor",
      click: () => runMenuAction("open in Cursor", () => openInCursor(target.path)),
    },
    {
      label: "Open with default app",
      click: () => runMenuAction("open with default app", async () => {
        const error = await shell.openPath(target.path);
        if (error) throw new Error(error);
      }),
    },
    { type: "separator" },
    {
      label: "Copy path",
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
): Promise<ArtifactContextMenuResult> {
  const target = await resolveArtifactContextTarget(input, roots);
  if (!target) return { shown: false, error: "invalid_target" };

  return showResolvedArtifactContextMenu(target, window);
}

export function showResolvedArtifactContextMenu(
  target: ResolvedArtifactContextTarget,
  window?: BrowserWindow,
): ArtifactContextMenuResult {
  Menu.buildFromTemplate(createArtifactContextMenuTemplate(target)).popup({ window });
  return { shown: true };
}
