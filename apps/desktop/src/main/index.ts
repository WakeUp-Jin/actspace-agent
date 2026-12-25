import { DesktopService, DesktopRpc, serviceInspectPort } from "./service";
import { ClientSettings } from "./client-settings";
import { CallLatencyLog } from "./resource-monitor/call-latency";
import { ResourceMonitorController } from "./resource-monitor/monitor-controller";
import { DesktopSpeechPlayback } from "./speech-playback";
import { resolveDesktopPythonRuntime } from "./python-runtime/python-runtime-service";
import { app, BrowserWindow, dialog, globalShortcut, nativeTheme, screen, session } from "electron";
import { presentQuickOpenWindow } from "./quick-open-window";
import { appendFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import type { AppDataRoots } from "./app-paths";
import { homedir } from "node:os";
import { ActSpaceLegacyPathEnvError, desktopPath, homePath, resolveActSpaceDesktopDataRoot, resolveActSpaceHome, type ActSpaceDataRootPlatform } from "@actspace/shared";
import { RUNTIME_FIXED_RENDERER_CHANNELS } from "@actspace/shared/runtime-v2";
import { desktopFallbackWorkspace, resolveAppDataRoots } from "./app-paths";
import { rotateLogIfOversized } from "./log-rotation";
import { resolveDesktopNonoPath } from "./sandbox-resources";
import { resolveDesktopUvPath } from "./evaluation-resources";
import { QuickOpenShortcutController } from "./quick-open-shortcut-controller";
import { registerFixedRendererIpc, type FixedRendererIpcRegistration } from "./remote-hosts/desktop-adapter";
import { LocalUpdateService } from "./local-update-service";
import { attachWindowLifecycle, claimDesktopInstance, createStderrWriter, installProcessErrorLogging, quitDesktop } from "./main-lifecycle";
import { RendererErrorLog } from "./renderer-error-log";
import { attachNavigationGuards, blockWebviewAttachment, buildContentSecurityPolicy, createAppUrlMatcher, createMainWindowOptions, installContentSecurityPolicy } from "./window-security";
import { followThemeBackground, StartupTheme, windowBackground } from "./startup-theme";

const DEV_SERVER_URL = process.env.VITE_DEV_SERVER_URL;
const APP_ID = process.env.ACTSPACE_DEV_APP_ID?.trim() || "com.actspace.desktop";
const APP_DISPLAY_NAME = process.env.ACTSPACE_DEV_APP_NAME?.trim() || "ActSpace";

let startupLogPath: string | undefined;
let mainWindow: BrowserWindow | undefined;
let service: DesktopService | undefined;
let resourceMonitor: ResourceMonitorController | undefined;
let speechPlayback: DesktopSpeechPlayback | undefined;
let fixedRendererIpc: FixedRendererIpcRegistration | undefined;
let quickOpenShortcutController: QuickOpenShortcutController | undefined;
let localUpdateService: LocalUpdateService | undefined;
let shuttingDown = false;
let bootstrapFailed = false;

blockWebviewAttachment(app);

const writeStderr = createStderrWriter(process.stderr);
installProcessErrorLogging((message, details) => {
  // 日志目录还没准备好时，错误只能写到 stderr。
  if (startupLogPath) void logMain(message, details);
  else writeStderr(formatLogLine(message, details));
});
// 条数上限是按应用这次运行算的：macOS 上关掉主窗口再打开，用的还是这一份。
const rendererErrorLog = new RendererErrorLog((message, details) => void logMain(message, details));

function pathPlatform(): ActSpaceDataRootPlatform {
  return process.platform === "darwin" || process.platform === "linux" || process.platform === "win32" ? process.platform : "other";
}

/** 在 ready 之前解析路径时出的错；到 `whenReady` 里再处理（旧环境变量要弹框，其余的照常进 `.catch`）。 */
let pathConfigError: unknown;

/**
 * 桌面端目录（Electron userData）：只放这台电脑上桌面外壳自己的东西。主目录见 `ensureDataDirectories`。
 * 必须在 `app` ready 之前设置，否则 Chromium 已经按默认路径初始化了缓存目录；所以在模块顶层调用。
 * 解析出错（比如设了旧环境变量）时不设置任何路径，把错误留给 `whenReady`。
 */
function configureAppPaths(): void {
  app.setName(APP_DISPLAY_NAME);
  try {
    const env = process.env, platform = pathPlatform(), homeDir = homedir();
    // 主目录也在这里检查一遍：旧环境变量对两个目录的解析都会报错，先于任何 setPath。
    resolveActSpaceHome({ env, platform, homeDir });
    app.setPath("userData", resolveActSpaceDesktopDataRoot({ env, platform, homeDir }));
  } catch (error) {
    pathConfigError = error;
  }
}

configureAppPaths();

// A second launch on Windows or Linux must exit before registering shortcuts or taking the desktop Host lease.
if (pathConfigError === undefined &&
    !claimDesktopInstance(app, () => shuttingDown ? undefined : getMainWindow())) {
  app.exit(0);
}

async function ensureDataDirectories(): Promise<AppDataRoots> {
  const dataRoot = resolveActSpaceHome({ env: process.env, platform: pathPlatform(), homeDir: homedir() });
  const roots = await resolveAppDataRoots({
    dataRoot,
    desktopRoot: app.getPath("userData"),
    defaultWorkspaceRoot: desktopFallbackWorkspace(dataRoot, () => app.getPath("documents")),
    cwd: process.cwd(),
    env: process.env,
  });
  // 主目录只有当前用户能进；已存在的目录不改权限。
  await mkdir(roots.dataRoot, { recursive: true, mode: 0o700 });
  await Promise.all([
    mkdir(roots.sessionRoot, { recursive: true }),
    mkdir(roots.logRoot, { recursive: true }),
    mkdir(roots.tmpRoot, { recursive: true }),
    mkdir(homePath(roots.dataRoot, "cache"), { recursive: true }),
  ]);
  startupLogPath = join(roots.logRoot, "desktop-v2.log");
  // 第一次写日志之前：超过 5 MB 就滚动一次（改名失败不影响启动）。
  await rotateLogIfOversized(startupLogPath);
  await logMain("v2 data directories ready", { dataRoot: roots.dataRoot, desktopRoot: roots.desktopRoot, sessionRoot: roots.sessionRoot });
  return roots;
}

async function logMain(message: string, details?: Record<string, unknown>): Promise<void> {
  const line = formatLogLine(message, details);
  if (startupLogPath) await appendFile(startupLogPath, line, "utf8").catch(() => undefined);
  if (process.env.ACTSPACE_LOG_STDERR === "1") writeStderr(line);
}

function formatLogLine(message: string, details?: Record<string, unknown>): string {
  return `${JSON.stringify({ at: new Date().toISOString(), message, ...(details ? { details } : {}) })}\n`;
}

function getMainWindow(): BrowserWindow | undefined {
  return mainWindow && !mainWindow.isDestroyed() ? mainWindow : undefined;
}

async function retryBusyLauncher(): Promise<boolean> {
  if (shuttingDown) return false;
  const options: Electron.MessageBoxOptions = {
    type: "warning", title: "ActSpace", message: "数据目录正在使用中",
    detail: "请先关闭使用同一数据目录的另一个 ActSpace 窗口。如果它正在退出，请稍等片刻后重试。",
    buttons: ["重试", "退出"], defaultId: 0, cancelId: 1,
  };
  const win = getMainWindow();
  const result = await (win ? dialog.showMessageBox(win, options) : dialog.showMessageBox(options));
  if (shuttingDown) return false;
  if (result.response === 0) return true;
  // This window still shows only the startup screen. Drop it before the
  // pending bootstrap can mount a renderer with no local service.
  getMainWindow()?.destroy();
  app.quit();
  return false;
}

async function createMainWindow(): Promise<BrowserWindow> {
  const indexHtmlPath = join(__dirname, "..", "..", "dist", "index.html");
  const win = new BrowserWindow(createMainWindowOptions({
    preload: join(__dirname, "..", "preload", "index.bundle.js"),
    title: APP_DISPLAY_NAME,
    backgroundColor: windowBackground(nativeTheme.shouldUseDarkColors),
    workArea: screen.getPrimaryDisplay().workAreaSize,
  }));
  mainWindow = win;
  followThemeBackground(win, nativeTheme);
  attachNavigationGuards(win, createAppUrlMatcher({ devServerUrl: DEV_SERVER_URL, indexHtmlPath }));
  attachWindowLifecycle(win, {
    onClosed: () => {
      if (mainWindow === win) mainWindow = undefined;
    },
  });
  resourceMonitor?.attachMainWindow(win);
  // 名册、Space 的实时推送是页面订阅的：页面重新加载、渲染进程崩溃、窗口关闭后订阅作废。
  const resetSpaceWatches = () => fixedRendererIpc?.reset();
  win.webContents.on("did-start-loading", resetSpaceWatches);
  win.webContents.on("render-process-gone", resetSpaceWatches);
  win.on("closed", resetSpaceWatches);
  rendererErrorLog.attach(win.webContents);
  if (DEV_SERVER_URL) await win.loadURL(DEV_SERVER_URL);
  else await win.loadFile(indexHtmlPath);
  return win;
}

async function bootRuntime(roots: AppDataRoots, theme: StartupTheme) {
  const packaged = app.isPackaged && !process.env.ACTSPACE_DEV_APP_ID;
  const resources = { packaged, resourcesPath: process.resourcesPath, repoRoot: join(__dirname, "../../../.."), env: process.env };
  const hostCalls = new CallLatencyLog();
  service = new DesktopService({
    onCall: (method, durationMs, ok) => hostCalls.record(method, Date.now(), durationMs, ok),
    entry: packaged ? join(process.resourcesPath, "app", "service", "dist", "cli.js") : join(__dirname, "../../../cli/dist/cli.js"),
    home: roots.dataRoot, desktopRoot: roots.desktopRoot, version: app.getVersion(),
    windowsSandboxPath: process.platform === "win32" && process.arch === "x64"
      ? join(packaged ? join(resources.resourcesPath, "app") : join(resources.repoRoot, "dist"), "sandbox-components", "win32-x64", "wxc-exec.exe")
      : undefined,
    nono: resolveDesktopNonoPath(resources), python: resolveDesktopPythonRuntime(resources)?.root, uv: resolveDesktopUvPath(resources),
    inspectPort: serviceInspectPort(process.env.ACTSPACE_INSPECT_SERVICE, packaged),
    onEvent: event => fixedRendererIpc?.event(event),
    onConnected: async hello => {
      await fixedRendererIpc?.connected(hello);
      await logMain("desktop service connected", { state: hello.state, epoch: hello.epoch });
    },
    onDisconnected: () => fixedRendererIpc?.disconnected(),
    onLocalServiceNotice: value => fixedRendererIpc?.localServiceNoticeChanged(value),
    retryBusyLauncher: process.platform === "win32" && process.env.ACTSPACE_VERIFY_DESKTOP !== "1" ? retryBusyLauncher : undefined,
    onFailure: message => dialog.showErrorBox("本机服务无法连接", message),
  });
  const rpc = new DesktopRpc(service);
  const settingsService = new ClientSettings(roots.desktopRoot, rpc, () => service?.hello?.state === "blocked");
  await settingsService.load();
  const quickOpenSettings = settingsService.shortcuts.quickOpen;
  quickOpenShortcutController = new QuickOpenShortcutController(globalShortcut, () => {
    const window = getMainWindow();
    if (!window) return;
    void presentQuickOpenWindow(window, screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea)
      .then((presented) => { if (presented) fixedRendererIpc?.requestQuickOpen(); })
      .catch((error) => void logMain("quick open presentation failed", { error: String(error) }));
  }, quickOpenSettings.accelerator);
  await logMain("v2 quick open initialized", quickOpenShortcutController.activate(quickOpenSettings));
  localUpdateService = new LocalUpdateService({
    desktopRoot: roots.desktopRoot,
    appPath: app.getPath("exe"),
    isPackaged: app.isPackaged,
    onReadyToReplace: () => app.quit(),
  });
  await localUpdateService.load();
  speechPlayback = new DesktopSpeechPlayback(roots.tmpRoot);
  resourceMonitor = new ResourceMonitorController({
    settings: settingsService,
    getMainWindow,
    desktopRoot: roots.desktopRoot,
    preloadPath: join(__dirname, "..", "preload", "index.bundle.js"),
    devServerUrl: DEV_SERVER_URL,
    distRoot: join(__dirname, "..", "..", "dist"),
    log: (message, details) => void logMain(message, details),
    hostCalls,
  });
  // Let Windows show a loading state while the local Host loads its plugins.
  // getBootstrapState waits for this same attempt before the renderer mounts.
  const startup = service.start().catch(async (error: unknown) => {
    if (!shuttingDown) await logMain("v2 boot failed", { error: error instanceof Error ? error.message : String(error) });
  });
  fixedRendererIpc = registerFixedRendererIpc({
    startup,
    localService: service,
    rpc, roots, settings: settingsService, speech: speechPlayback, hello: () => service?.hello,
    quickOpen: quickOpenShortcutController,
    localUpdate: localUpdateService,
    theme,
    getMainWindow,
    log: (message, details) => void logMain(message, details),
  });
  return { startup };
}

app.whenReady().then(async () => {
  if (pathConfigError !== undefined) {
    // 设了旧环境变量：此时没有创建窗口、没有写任何数据目录，弹框后以 2 退出。
    if (!(pathConfigError instanceof ActSpaceLegacyPathEnvError)) throw pathConfigError;
    dialog.showErrorBox("ActSpace 无法启动", pathConfigError.message);
    app.exit(2);
    return;
  }
  app.setAppUserModelId(APP_ID);
  installContentSecurityPolicy(session.defaultSession, buildContentSecurityPolicy({ devServerUrl: DEV_SERVER_URL }));
  const roots = await ensureDataDirectories();
  // 建窗口之前恢复：窗口底色和页面第一帧都取决于 nativeTheme。
  const theme = new StartupTheme(desktopPath(roots.desktopRoot, "startupTheme"), nativeTheme, (message, details) => void logMain(message, details));
  await theme.restore();
  const { startup } = await bootRuntime(roots, theme);
  if (process.platform !== "win32") await startup;
  if (shuttingDown) return;
  const window = await createMainWindow();
  await startup;
  if (shuttingDown) return;
  if (process.env.ACTSPACE_VERIFY_DESKTOP === "1" && process.send && process.env.ACTSPACE_HOME && process.env.ACTSPACE_DESKTOP_DATA_DIR) {
    const { verifyDesktop } = await import("./verify-desktop");
    await verifyDesktop(window, service, startupLogPath!);
    app.quit();
    return;
  }
  app.on("activate", async () => {
    // 资源监控悬浮窗也是窗口，不能按窗口总数判断主窗口在不在。
    if (!getMainWindow()) await createMainWindow();
  });
}).catch(async (error: unknown) => {
  if (shuttingDown) return;
  bootstrapFailed = true;
  const message = error instanceof Error ? error.message : String(error);
  try {
    await logMain("desktop bootstrap failed", { error: message });
    if (process.env.ACTSPACE_VERIFY_DESKTOP !== "1") {
      const hint = startupLogPath ? "\n\n启动日志位于 " + startupLogPath : "";
      dialog.showErrorBox("ActSpace 无法启动", "请检查数据目录是否可用、磁盘空间是否充足，然后重试。" + hint);
    }
  } finally {
    app.quit();
  }
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});

app.on("before-quit", (event) => {
  event.preventDefault();
  if (shuttingDown) return;
  shuttingDown = true;
  quitDesktop(startedAt => [
    ["notify renderer", () => getMainWindow()?.webContents.send(RUNTIME_FIXED_RENDERER_CHANNELS.appShuttingDown, { reason: "normal" })],
    ["service", () => service?.stop(startedAt)],
    ["quick open", () => quickOpenShortcutController?.dispose()],
    ["local update", () => localUpdateService?.dispose()],
    ["resource monitor", () => resourceMonitor?.dispose()],
    ["speech playback", () => speechPlayback?.dispose()],
    ["fixed renderer ipc", () => fixedRendererIpc?.dispose()],
  ], (message, details) => void logMain(message, details), code => app.exit(bootstrapFailed ? 1 : code));
});
