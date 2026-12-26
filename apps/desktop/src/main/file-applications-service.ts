import { execFile } from "node:child_process";
import { shell } from "electron";
import type {
  WorkspaceFileApplication,
  WorkspaceFileApplicationsInput,
  WorkspaceFileApplicationsResult,
  WorkspaceOpenFileInput,
  WorkspaceOpenFileResult,
} from "@actspace/shared";
import type { DesktopRpc } from "./service";
import type { FileOpenerStore } from "./file-openers";
import { basename, isAbsolute, join } from "node:path";
import { tmpdir } from "node:os";

/**
 * 交付卡的「用应用打开」：列出文件的关联应用，并用其中之一打开或在 Finder 中显示。
 * 查询脚本和去重规则移植自 DeepSeek Harness `util/native-command/file-applications.ts`（MIT 许可，见 `renderer/components/files/DEEPSEEK_HARNESS_LICENSE.txt`）。
 */

/** AppKit 在系统 JXA 宿主里运行；路径只作为 argv 传入，不拼进脚本源码。 */
const MAC_APPLICATIONS = `
ObjC.import('AppKit');
function run(argv) {
  var workspace = $.NSWorkspace.sharedWorkspace;
  var file = $.NSURL.fileURLWithPath(argv[0]);
  var preferred = workspace.URLForApplicationToOpenURL(file);
  var preferredPath = preferred.isNil() ? null : ObjC.unwrap(preferred.path);
  var urls = workspace.URLsForApplicationsToOpenURL(file);
  var apps = [];
  for (var i = 0; i < urls.count; i++) {
    var url = urls.objectAtIndex(i);
    var path = ObjC.unwrap(url.path);
    var image = null;
    if (argv[1] === 'icons') {
      var icon = workspace.iconForFile(path);
      var thumbnail = $.NSImage.alloc.initWithSize($.NSMakeSize(32, 32));
      thumbnail.lockFocus;
      icon.drawInRectFromRectOperationFraction($.NSMakeRect(0, 0, 32, 32), $.NSZeroRect, $.NSCompositingOperationSourceOver, 1);
      thumbnail.unlockFocus;
      var bitmap = $.NSBitmapImageRep.imageRepWithData(thumbnail.TIFFRepresentation);
      var png = bitmap.representationUsingTypeProperties($.NSBitmapImageFileTypePNG, $({}));
      image = png.isNil() ? null : 'data:image/png;base64,' + ObjC.unwrap(png.base64EncodedStringWithOptions(0));
    }
    var bundle = $.NSBundle.bundleWithURL(url);
    var bundleId = bundle.isNil() || bundle.bundleIdentifier.isNil() ? null : ObjC.unwrap(bundle.bundleIdentifier);
    var version = bundle.isNil() ? null : bundle.objectForInfoDictionaryKey('CFBundleShortVersionString');
    apps.push({
      id: path,
      name: ObjC.unwrap($.NSFileManager.defaultManager.displayNameAtPath(path)),
      default: path === preferredPath,
      icon: image,
      bundle: bundleId,
      version: version === null || version.isNil() ? null : String(ObjC.unwrap(version))
    });
  }
  return JSON.stringify(apps);
}`;

export type FileApplicationsDeps = {
  platform?: NodeJS.Platform;
  /** 运行外部命令并返回 stdout；失败时抛错。 */
  run?: (file: string, args: string[]) => Promise<string>;
  openPath?: (path: string) => Promise<string>;
  showItemInFolder?: (path: string) => void;
  /** 「打开方式」记忆；不传则不读不记。 */
  openers?: FileOpenerStore;
};

type MacApplication = WorkspaceFileApplication & { bundle: string | null; version: string | null };

async function resolveTarget(input: { workspaceRoot?: string; relativePath: string }, roots: DesktopRpc): Promise<string | null> {
  const { workspaceRoot, relativePath } = input;
  const target = await roots.request("workspaces.resolvePath", { workspaceRoot, relativePath }).catch(() => null);
  return target?.path ?? null;
}

async function queryMacApplications(path: string, display: boolean, deps: FileApplicationsDeps): Promise<MacApplication[]> {
  const run = deps.run ?? runCommand;
  const stdout = await run("/usr/bin/osascript", ["-l", "JavaScript", "-e", MAC_APPLICATIONS, path, display ? "icons" : "handlers"]);
  return parseMacApplications(JSON.parse(stdout));
}

export function parseMacApplications(value: unknown): MacApplication[] {
  if (!Array.isArray(value)) throw new Error("Invalid native application list");
  return value.map((entry: unknown) => {
    if (typeof entry !== "object" || entry === null) throw new Error("Invalid native application entry");
    const item = entry as Record<string, unknown>;
    if (typeof item.id !== "string" || !item.id || typeof item.name !== "string" || typeof item.default !== "boolean") {
      throw new Error("Invalid native application entry");
    }
    const icon = typeof item.icon === "string" && item.icon.startsWith("data:image/png;base64,") ? item.icon : undefined;
    return {
      id: item.id,
      name: item.name,
      default: item.default,
      ...(icon ? { iconDataUrl: icon } : {}),
      bundle: typeof item.bundle === "string" && item.bundle ? item.bundle : null,
      version: typeof item.version === "string" && item.version ? item.version : null,
    };
  });
}

/**
 * 自动更新的应用会在磁盘上留下多份副本，LaunchServices 会全部登记。
 * 和 Finder 一样，bundle id 与显示名相同的副本合并为一项：优先系统默认，其次最高版本，位置取该组第一次出现处。
 * 打开时的校验不走这一步，所以被合并掉的副本仍然可以打开。
 */
export function dedupeMacApplications(applications: readonly MacApplication[]): WorkspaceFileApplication[] {
  const order: MacApplication[] = [];
  const groups = new Map<string, number>();
  for (const app of applications) {
    if (app.bundle === null) {
      order.push(app);
      continue;
    }
    const key = `${app.bundle}\u0000${app.name}`;
    const index = groups.get(key);
    if (index === undefined) {
      groups.set(key, order.length);
      order.push(app);
      continue;
    }
    const held = order[index];
    if (held.default) continue;
    if (app.default || compareVersions(app.version, held.version) > 0) order[index] = app;
  }
  return order.map(({ bundle: _bundle, version: _version, ...app }) => app);
}

function compareVersions(left: string | null, right: string | null): number {
  if (left === null || right === null) return left === right ? 0 : left === null ? -1 : 1;
  const a = left.split(".");
  const b = right.split(".");
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const difference = (Number(a[i]) || 0) - (Number(b[i]) || 0);
    if (difference !== 0) return difference;
  }
  return 0;
}

/** 先按路径找记住的应用；同一应用换了副本（自动更新等）时按显示名认。 */
function findRemembered<T extends { id: string; name: string }>(apps: readonly T[], remembered: { id: string; name: string } | undefined): T | undefined {
  if (!remembered) return undefined;
  return apps.find((app) => app.id === remembered.id) ?? apps.find((app) => app.name === remembered.name);
}

export async function listWorkspaceFileApplications(
  input: WorkspaceFileApplicationsInput,
  deps: FileApplicationsDeps = {},
): Promise<WorkspaceFileApplicationsResult> {
  // Query Launch Services by file type only. Opening the actual file requires a service-resolved path.
  const relative = input.relativePath;
  if (!relative || isAbsolute(relative) || relative.split(/[\\/]/).some(part => !part || part === "." || part === ".."))
    return { applications: [], error: "invalid_target" };
  const path = join(tmpdir(), basename(relative));
  if ((deps.platform ?? process.platform) !== "darwin") return { applications: [] };
  try {
    return { applications: dedupeMacApplications(await queryMacApplications(path, true, deps)) };
  } catch {
    return { applications: [], error: "query_failed" };
  }
}

/** 文件菜单「打开方式」用：关联应用（去重、带图标），`current` 是单击时会用的那个。非 macOS 返回空。 */
export async function listOpenWithChoices(path: string, deps: FileApplicationsDeps = {}): Promise<Array<WorkspaceFileApplication & { current: boolean }>> {
  if ((deps.platform ?? process.platform) !== "darwin") return [];
  const apps = dedupeMacApplications(await queryMacApplications(path, true, deps));
  const current = findRemembered(apps, await deps.openers?.get(path)) ?? apps.find((app) => app.default);
  return apps.map((app) => ({ ...app, current: app === current }));
}

export async function openWorkspaceFile(
  input: WorkspaceOpenFileInput,
  roots: DesktopRpc,
  deps: FileApplicationsDeps = {},
): Promise<WorkspaceOpenFileResult> {
  const path = await resolveTarget(input, roots);
  if (!path) return { ok: false, error: "invalid_target", message: "File was not found in the workspace." };
  return openResolvedFile(path, input, deps);
}

/** 对一个 main 已经确认存在、确认可以交给外部应用的本机路径执行打开或显示。 */
export async function openResolvedFile(
  path: string,
  input: Pick<WorkspaceOpenFileInput, "action" | "applicationId">,
  deps: FileApplicationsDeps = {},
): Promise<WorkspaceOpenFileResult> {
  try {
    if (input.action === "reveal") {
      (deps.showItemInFolder ?? shell.showItemInFolder)(path);
      return { ok: true };
    }
    const mac = (deps.platform ?? process.platform) === "darwin";
    if (!input.applicationId) {
      const remembered = mac ? await deps.openers?.get(path) : undefined;
      // 记住的应用不再关联这个文件时退回系统默认。
      const app = remembered ? findRemembered(await queryMacApplications(path, false, deps), remembered) : undefined;
      if (app) {
        await (deps.run ?? runCommand)("/usr/bin/open", ["-a", app.id, path]);
        return { ok: true };
      }
      const error = await (deps.openPath ?? shell.openPath)(path);
      // 实测（2026-11-01，macOS）：没有关联应用的扩展名会让 shell.openPath 返回 "Failed to open path"，
      // 系统不会自己弹框；目标已由调用方确认存在，所以这个错误串按“没有可用应用”处理。
      return error ? { ok: false, error: "no_application", message: error } : { ok: true };
    }
    // 应用 id 来自 renderer，只接受当前仍关联到这个文件的应用（含去重前的全部副本）。
    if (!mac) return { ok: false, error: "not_registered", message: "Choosing an application is only available on macOS." };
    const chosen = (await queryMacApplications(path, false, deps)).find((app) => app.id === input.applicationId);
    if (!chosen) return { ok: false, error: "not_registered", message: "Application is not registered for this file." };
    await (deps.run ?? runCommand)("/usr/bin/open", ["-a", chosen.id, path]);
    // 记不住不影响这次打开。
    await deps.openers?.remember(path, chosen.default ? null : chosen).catch((error) => console.error("[file-openers] save failed", error));
    return { ok: true };
  } catch (error) {
    return { ok: false, error: "open_failed", message: error instanceof Error ? error.message.slice(0, 500) : String(error) };
  }
}

function runCommand(file: string, args: string[]): Promise<string> {
  return new Promise((resolveResult, reject) => {
    execFile(file, args, { timeout: 10_000, windowsHide: true, encoding: "utf8", maxBuffer: 8 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (error) reject(new Error(String(stderr || error.message).trim()));
      else resolveResult(stdout);
    });
  });
}
