import { trimTrailing } from "./trim-trailing";

/**
 * 主目录与桌面端目录的位置和内部布局，唯一定义处。设计见 docs/design-docs/core-directory-layout.md。
 * 不引用任何 Node 模块：用户目录由调用方传入，界面进程也能安全引用。
 */

export const ACTSPACE_HOME_ENV = "ACTSPACE_HOME";
export const ACTSPACE_DESKTOP_DATA_ENV = "ACTSPACE_DESKTOP_DATA_DIR";
export const ACTSPACE_HOME_DIRECTORY_NAME = ".actspace";
export const ACTSPACE_DATA_DIRECTORY_NAME = "ActSpace";

/** 已不再支持的旧环境变量。设了其中任何一个，解析路径时直接报错，不做别名。 */
export const ACTSPACE_LEGACY_PATH_ENVS = Object.freeze(["ACTSPACE_DATA_DIR", "ACTSPACE_HARNESS_HOME"] as const);

export type ActSpaceDataRootPlatform = "darwin" | "linux" | "win32" | "other";

/** 主目录里每一项的相对路径，用 `/` 分段。 */
export const HOME_LAYOUT = Object.freeze({
  rules: "AGENTS.md",
  skills: "skills",
  prompts: "prompts",
  settings: "settings.json",
  computerUseApplications: "computer-use-applications.json",
  secrets: "secrets.json",
  workspaces: "workspaces.json",
  sessions: "sessions",
  artifacts: "artifacts",
  /** 输入框粘贴的图片；任务内容（含排队消息）会长期引用这里的绝对路径，所以不能放 tmp/。 */
  composerAttachments: "artifacts/composer-attachments",
  worktrees: "worktrees",
  harness: "harness",
  harnessRepo: "harness/repo",
  harnessWorktrees: "harness/worktrees",
  harnessState: "harness/state",
  harnessArtifacts: "harness/artifacts",
  harnessStats: "harness/stats",
  /** Harness 自进化（V2-03 §6）：Harness 工程师的设置、状态、每次运行的工作目录、评估基线、评估任务和结果、自建题目录。 */
  harnessEvolution: "harness/evolution",
  harnessEvolutionSettings: "harness/evolution/settings.json",
  harnessEvolutionState: "harness/evolution/state.json",
  harnessEvolutionRuns: "harness/evolution/runs",
  harnessEvolutionBaselines: "harness/evolution/baselines",
  harnessEvolutionEval: "harness/evolution/eval",
  harnessEvolutionTasks: "harness/evolution/tasks",
  /** 名册里的 Agent：`agents/<agentId>/agent.json`（Space V1）。 */
  agents: "agents",
  peerRoster: "peer-roster",
  peerCalls: "peer-calls.sqlite",
  /** 每个 Space 一个目录：`spaces/<spaceId>/{space.json, board.jsonl, messages.jsonl, subscriptions.json, events.jsonl, viewed.json, library/}`（Space V1）。 */
  spaces: "spaces",
  plugins: "plugins",
  pythonExtensions: "runtime/python-ext",
  /** 评估用的 Harbor：按依赖清单摘要分目录的 Python 环境，加 uv 下载的 Python（`python/`）。 */
  harborRuntime: "runtime/harbor",
  cache: "cache",
  /** 运行中的应用才有的文件：本机入口的套接字 `run/entrance.sock`（外部引擎 Agent）。应用退出时删掉。 */
  run: "run",
  tmp: "tmp",
});

/** 桌面端目录里 ActSpace 自己写的每一项。 */
export const DESKTOP_LAYOUT = Object.freeze({
  resourceMonitorWindow: "resource-monitor-window.json",
  /** 上次选的主题。渲染端的偏好要等页面脚本跑起来才读得到，主进程建窗口之前先看这份副本。 */
  startupTheme: "startup-theme.json",
  localUpdateConfig: "local-update.json",
  enginePaths: "engine-paths",
  remoteHosts: "remote-hosts.json",
  remoteHostCredentials: "remote-host-credentials.json",
  remoteSessionCache: "remote-session-cache",
  logs: "logs",
  tmp: "tmp",
});

export function homePath(home: string, entry: keyof typeof HOME_LAYOUT, ...segments: string[]): string {
  return layoutPath(home, HOME_LAYOUT[entry], segments);
}

/** 兼容旧版从工程师轨迹分叉留下的会话：没有工程师标记，仍指向本机内部运行目录。 */
export function isHarnessRunDirectory(home: string | undefined, root: string | null | undefined): boolean {
  if (!home || !root) return false;
  const windows = isAbsolute(home, "win32");
  const normalize = (path: string) => windows ? path.replaceAll("\\", "/").toLowerCase() : path;
  const runs = normalize(homePath(home, "harnessEvolutionRuns"));
  const path = normalize(root);
  return path === runs || path.startsWith(runs + "/");
}

export function desktopPath(desktopRoot: string, entry: keyof typeof DESKTOP_LAYOUT, ...segments: string[]): string {
  return layoutPath(desktopRoot, DESKTOP_LAYOUT[entry], segments);
}

/** 桌面 Host 首次启动创建在数据目录旁的工作区名称。 */
export function desktopWorkspaceDirectoryName(dataDirectoryName: string): string {
  return "." + dataDirectoryName.replace(/^\.+/, "") + "-workspace";
}

export type ActSpaceHomeOptions = {
  readonly explicit?: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly platform: ActSpaceDataRootPlatform;
  readonly homeDir: string;
};

/** explicit → `ACTSPACE_HOME` → `<homeDir>/.actspace`；三个平台相同，不按 XDG 拆分。 */
export function resolveActSpaceHome(options: ActSpaceHomeOptions): string {
  const env = options.env ?? {};
  assertNoLegacyPathEnv(env);
  if (isSet(options.explicit)) return normalizeAbsolute(options.explicit, options.platform);
  const fromEnv = env[ACTSPACE_HOME_ENV];
  if (isSet(fromEnv)) return normalizeAbsolute(fromEnv, options.platform);
  return join(options.homeDir, ACTSPACE_HOME_DIRECTORY_NAME);
}

export type ActSpaceDesktopDataRootOptions = {
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly platform: ActSpaceDataRootPlatform;
  readonly homeDir: string;
};

/** `ACTSPACE_DESKTOP_DATA_DIR` → 平台默认（macOS 与 Electron userData 相同）。 */
export function resolveActSpaceDesktopDataRoot(options: ActSpaceDesktopDataRootOptions): string {
  const env = options.env ?? {};
  assertNoLegacyPathEnv(env);
  const fromEnv = env[ACTSPACE_DESKTOP_DATA_ENV];
  if (isSet(fromEnv)) return normalizeAbsolute(fromEnv, options.platform);
  return platformDesktopDefault(env, options);
}

function platformDesktopDefault(env: Readonly<Record<string, string | undefined>>, options: { readonly platform: ActSpaceDataRootPlatform; readonly homeDir: string }): string {
  if (options.platform === "darwin") return join(options.homeDir, "Library", "Application Support", ACTSPACE_DATA_DIRECTORY_NAME);
  if (options.platform === "win32") return join(env.APPDATA ?? join(options.homeDir, "AppData", "Roaming"), ACTSPACE_DATA_DIRECTORY_NAME);

  const dataHome = env.XDG_DATA_HOME;
  return join(dataHome !== undefined && isAbsolute(dataHome, options.platform) ? dataHome : join(options.homeDir, ".local", "share"), ACTSPACE_DATA_DIRECTORY_NAME);
}

/** Thrown when a retired path variable is set; callers can print `message` without a stack. */
export class ActSpaceLegacyPathEnvError extends Error {
  readonly variable: string;
  constructor(variable: string) {
    super(`${variable} is no longer supported. Use ${ACTSPACE_HOME_ENV} for the ActSpace home directory (and ${ACTSPACE_DESKTOP_DATA_ENV} for the desktop data directory) and unset ${variable}. See docs/design-docs/core-directory-layout.md.`);
    this.name = "ActSpaceLegacyPathEnvError";
    this.variable = variable;
  }
}

/** Throws `ActSpaceLegacyPathEnvError` when `ACTSPACE_DATA_DIR` or `ACTSPACE_HARNESS_HOME` is set to a non-blank value. */
export function assertNoLegacyPathEnv(env: Readonly<Record<string, string | undefined>>): void {
  for (const name of ACTSPACE_LEGACY_PATH_ENVS) {
    if (isSet(env[name])) throw new ActSpaceLegacyPathEnvError(name);
  }
}

function layoutPath(root: string, entry: string, segments: readonly string[]): string {
  const windows = root.includes("\\");
  const separator = windows ? "\\" : "/";
  const parts = [...entry.split("/"), ...segments.flatMap(segment => segment.split(windows ? /[\\/]+/ : "/"))].filter(Boolean);
  const base = trimTrailing(root, "\\/");
  return [base, ...parts].join(separator) || separator;
}

function isSet(value: string | undefined): value is string {
  return value !== undefined && value.trim() !== "";
}

function normalizeAbsolute(value: string, platform: ActSpaceDataRootPlatform): string {
  const trimmed = value.trim();
  return platform === "win32" ? trimmed.replaceAll("/", "\\") : trimmed;
}

function isAbsolute(value: string, platform: ActSpaceDataRootPlatform): boolean {
  return platform === "win32" ? /^[A-Za-z]:[\\/]/.test(value) || value.startsWith("\\\\") : value.startsWith("/");
}

function join(...parts: string[]): string {
  const first = parts[0] ?? "";
  const separator = first.includes("\\") ? "\\" : "/";
  return parts.map((part, index) => trimTrailing(index === 0 ? part : part.replace(/^[\\/]+/, ""), "\\/")).filter(Boolean).join(separator);
}
