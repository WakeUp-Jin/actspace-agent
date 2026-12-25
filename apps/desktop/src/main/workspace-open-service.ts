import { execFile } from "node:child_process";
import { stat } from "node:fs/promises";
import { homedir } from "node:os";
import * as nodePath from "node:path";
import { dirname, resolve } from "node:path";
import { nativeImage, shell } from "electron";
import { fileManagerName } from "../file-manager";
import {
  isLexicallyInside,
  type WorkspaceOpenInput,
  type WorkspaceOpenResult,
  type WorkspaceOpenTool,
  type WorkspaceOpenToolId,
  type WorkspaceOpenToolsResult,
} from "@actspace/shared";
import type { AppDataRoots } from "./app-paths";

type AppDefinition = { label: string; appName: string; bundlePaths: string[]; iconFiles: string[] };

const userApplications = resolve(homedir(), "Applications");

const TOOL_DEFINITIONS: Record<WorkspaceOpenToolId, AppDefinition> = {
  vscode: {
    label: "VS Code",
    appName: "Visual Studio Code",
    bundlePaths: ["/Applications/Visual Studio Code.app", resolve(userApplications, "Visual Studio Code.app")],
    iconFiles: ["Code.icns"],
  },
  cursor: {
    label: "Cursor",
    appName: "Cursor",
    bundlePaths: ["/Applications/Cursor.app", resolve(userApplications, "Cursor.app")],
    iconFiles: ["Cursor.icns"],
  },
  finder: {
    label: "Finder",
    appName: "Finder",
    bundlePaths: ["/System/Library/CoreServices/Finder.app"],
    iconFiles: ["Finder.icns"],
  },
  terminal: {
    label: "Terminal",
    appName: "Terminal",
    bundlePaths: ["/System/Applications/Utilities/Terminal.app", "/Applications/Utilities/Terminal.app"],
    iconFiles: ["Terminal.icns"],
  },
  iterm2: {
    label: "iTerm2",
    appName: "iTerm",
    bundlePaths: ["/Applications/iTerm.app", "/Applications/iTerm2.app", resolve(userApplications, "iTerm.app")],
    iconFiles: ["iTerm2 App Icon for Release.icns", "iTerm.icns"],
  },
};

export type OpenCommandRunner = (args: string[]) => Promise<{ ok: boolean; message?: string }>;
export type WorkspaceAppIconLoader = (input: { bundlePath: string; iconPath?: string }) => Promise<string | undefined>;

const iconCache = new Map<string, Promise<string | undefined>>();

/**
 * 应用图标：QuickLook 缩略图给出 .app 的真实图标（`app.getFileIcon` 在 macOS 上按扩展名取，所有应用同一个通用图标）。
 * 按应用路径缓存，取不到的不缓存，下次打开菜单再试；取不到时 renderer 用线性图标。
 */
export const loadNativeAppIcon: WorkspaceAppIconLoader = ({ bundlePath, iconPath }) => {
  const cached = iconCache.get(bundlePath);
  if (cached) return cached;
  const pending = (async () => {
    for (const path of iconPath ? [bundlePath, iconPath] : [bundlePath]) {
      try {
        const image = await nativeImage.createThumbnailFromPath(path, { width: 32, height: 32 });
        if (!image.isEmpty()) return image.toDataURL();
      } catch {
        // 换下一个来源。
      }
    }
    return undefined;
  })();
  iconCache.set(bundlePath, pending);
  void pending.then((icon) => { if (!icon) iconCache.delete(bundlePath); });
  return pending;
};

export async function listWorkspaceOpenTools(
  runner: OpenCommandRunner = runOpenCommand,
  loadIcon?: WorkspaceAppIconLoader,
  platform: NodeJS.Platform = process.platform,
): Promise<WorkspaceOpenToolsResult> {
  // 沿用已有的 finder 标识，非 macOS 只列出可用的系统文件管理器。
  if (platform !== "darwin") return { tools: [{ id: "finder", label: fileManagerName(platform), available: true }] };
  const tools = await Promise.all(
    (Object.entries(TOOL_DEFINITIONS) as Array<[WorkspaceOpenToolId, AppDefinition]>).map(async ([id, definition]) => {
      const available = (await runner(["-Ra", definition.appName])).ok;
      const bundlePath = available ? await findAppBundle(definition.bundlePaths) : undefined;
      const iconPath = bundlePath ? await findAppIcon(bundlePath, definition.iconFiles) : undefined;
      const iconDataUrl = bundlePath && loadIcon ? await loadIcon({ bundlePath, iconPath }) : undefined;
      return { id, label: definition.label, available, iconDataUrl } satisfies WorkspaceOpenTool;
    }),
  );
  return { tools };
}

async function findAppIcon(bundlePath: string, iconFiles: string[]): Promise<string | undefined> {
  for (const iconFile of iconFiles) {
    const candidate = resolve(bundlePath, "Contents", "Resources", iconFile);
    try {
      if ((await stat(candidate)).isFile()) return candidate;
    } catch {
      // The icon loader reads the bundle itself first; a missing .icns only drops the fallback source.
    }
  }
  return undefined;
}

async function findAppBundle(candidates: string[]): Promise<string | undefined> {
  for (const candidate of candidates) {
    try {
      if ((await stat(candidate)).isDirectory()) return candidate;
    } catch {
      // Apps can be installed outside the standard bundle locations. In that case
      // opening still works through Launch Services and the renderer uses its fallback icon.
    }
  }
  return undefined;
}

/**
 * 每个工具能接受的目标形态不同，不能一律把文件路径丢给 `open -a`：
 * - 终端类只能接目录，给它一个文件会变成「用终端执行/打开这个文件」；
 * - Finder 给文件时用 `-R` 在父目录里选中它，比打开文件本身（等于用默认应用运行）更符合预期；
 * - 编辑器类直接接文件路径。
 */
function openArgsFor(
  toolId: WorkspaceOpenToolId,
  appName: string,
  target: string,
  targetIsDirectory: boolean,
): string[] {
  if (toolId === "terminal" || toolId === "iterm2") {
    return ["-a", appName, targetIsDirectory ? target : dirname(target)];
  }
  if (toolId === "finder") {
    return targetIsDirectory ? ["-a", appName, target] : ["-R", target];
  }
  return ["-a", appName, target];
}

export async function openWorkspaceInTool(
  input: WorkspaceOpenInput,
  roots: AppDataRoots,
  checkedPath: string,
  runner: OpenCommandRunner = runOpenCommand,
  platform: NodeJS.Platform = process.platform,
): Promise<WorkspaceOpenResult> {
  const workspaceRoot = resolve(input.workspaceRoot ?? roots.defaultWorkspaceRoot);
  const definition = TOOL_DEFINITIONS[input.toolId];
  if (!definition) {
    return { ok: false, workspaceRoot, toolId: input.toolId, error: "open_failed", message: "Unknown workspace tool." };
  }

  try {
    const info = await stat(workspaceRoot);
    if (!info.isDirectory()) throw new Error("not a directory");
  } catch {
    return { ok: false, workspaceRoot, toolId: input.toolId, error: "invalid_workspace", message: "Workspace root was not found." };
  }

  // 目标解析必须在「root 是合法目录」之后做，否则越界判断的基准本身就不可信。
  const target = checkedPath;
  let targetIsDirectory = true;
  const requested = (input.relativePath ?? "").replace(/\\/g, "/").replace(/^\/+/, "");
  if (requested) {
    const abs = resolve(workspaceRoot, requested);
    if (!isLexicallyInside(nodePath, workspaceRoot, abs, { includeRoot: true })) {
      return { ok: false, workspaceRoot, toolId: input.toolId, relativePath: requested, error: "escapes_root", message: "Target escapes the workspace root." };
    }
    try {
      targetIsDirectory = (await stat(target)).isDirectory();
    } catch {
      return { ok: false, workspaceRoot, toolId: input.toolId, relativePath: requested, error: "invalid_workspace", message: "Target was not found." };
    }

  }
  const relativePath = requested || undefined;

  if (platform !== "darwin") {
    const result = { workspaceRoot, toolId: input.toolId, relativePath };
    if (input.toolId !== "finder") return { ...result, ok: false, error: "unsupported_platform", message: "当前系统不支持此应用。" };
    try {
      if (targetIsDirectory) {
        const error = await shell.openPath(target);
        if (error) return { ...result, ok: false, error: "open_failed", message: error };
      } else {
        // 文件只在父目录中选中，避免用默认程序执行。
        shell.showItemInFolder(target);
      }
      return { ...result, ok: true };
    } catch {
      return { ...result, ok: false, error: "open_failed", message: "无法在文件管理器中显示，请重试。" };
    }
  }

  const installed = await runner(["-Ra", definition.appName]);
  if (!installed.ok) {
    return { ok: false, workspaceRoot, toolId: input.toolId, relativePath, error: "not_installed", message: `${definition.label} is not installed.` };
  }

  const opened = await runner(openArgsFor(input.toolId, definition.appName, target, targetIsDirectory));
  return opened.ok
    ? { ok: true, workspaceRoot, toolId: input.toolId, relativePath }
    : { ok: false, workspaceRoot, toolId: input.toolId, relativePath, error: "open_failed", message: opened.message ?? `Failed to open ${definition.label}.` };
}

function runOpenCommand(args: string[]): Promise<{ ok: boolean; message?: string }> {
  return new Promise((resolveResult) => {
    execFile("/usr/bin/open", args, { timeout: 8_000, windowsHide: true, encoding: "utf8" }, (error, _stdout, stderr) => {
      resolveResult(error ? { ok: false, message: String(stderr ?? error.message).trim().slice(0, 500) } : { ok: true });
    });
  });
}
