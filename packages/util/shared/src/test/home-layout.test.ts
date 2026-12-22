import { describe, expect, it } from "vitest";
import {
  ACTSPACE_DESKTOP_DATA_ENV,
  ACTSPACE_HOME_ENV,
  DESKTOP_LAYOUT,
  HOME_LAYOUT,
  desktopPath,
  homePath,
  isHarnessRunDirectory,
  resolveActSpaceDesktopDataRoot,
  resolveActSpaceHome,
} from "../home-layout";

it("recognizes only the current home's Harness run directories, including old Windows paths", () => {
  const root = "D:\\User Files\\测试\\.actspace\\";
  expect(isHarnessRunDirectory(root, "d:/user files/测试/.ACTSPACE/harness/evolution/runs/h1")).toBe(true);
  expect(isHarnessRunDirectory(root, homePath(root, "harnessEvolutionRuns"))).toBe(true);
  expect(isHarnessRunDirectory(root, homePath(root, "harnessEvolutionRuns") + "-workspace\\h1")).toBe(false);
  expect(isHarnessRunDirectory("/data", "/Data/harness/evolution/runs/h1")).toBe(false);
  expect(isHarnessRunDirectory("/data", "/data/harness/evolution/runs/h1")).toBe(true);
  expect(isHarnessRunDirectory(undefined, "/harness/evolution/runs/h1")).toBe(false);
  expect(isHarnessRunDirectory(root, null)).toBe(false);
});

describe("resolveActSpaceHome", () => {
  it("defaults to ~/.actspace on every platform", () => {
    expect(resolveActSpaceHome({ platform: "darwin", homeDir: "/Users/me" })).toBe("/Users/me/.actspace");
    expect(resolveActSpaceHome({ platform: "linux", homeDir: "/home/me", env: { XDG_DATA_HOME: "/home/me/.local/share" } })).toBe("/home/me/.actspace");
    expect(resolveActSpaceHome({ platform: "win32", homeDir: "C:\\Users\\me", env: { APPDATA: "C:\\Users\\me\\AppData\\Roaming" } })).toBe("C:\\Users\\me\\.actspace");
    expect(resolveActSpaceHome({ platform: "other", homeDir: "/home/me" })).toBe("/home/me/.actspace");
  });

  it("uses ACTSPACE_HOME, and explicit wins over it", () => {
    expect(resolveActSpaceHome({ env: { [ACTSPACE_HOME_ENV]: "/tmp/env-home" }, platform: "darwin", homeDir: "/Users/me" })).toBe("/tmp/env-home");
    expect(resolveActSpaceHome({ explicit: "/tmp/explicit", env: { [ACTSPACE_HOME_ENV]: "/tmp/env-home" }, platform: "darwin", homeDir: "/Users/me" })).toBe("/tmp/explicit");
  });

  it("treats blank values as unset and trims the rest", () => {
    expect(resolveActSpaceHome({ explicit: "  ", env: { [ACTSPACE_HOME_ENV]: "   " }, platform: "linux", homeDir: "/home/me" })).toBe("/home/me/.actspace");
    expect(resolveActSpaceHome({ env: { [ACTSPACE_HOME_ENV]: " /tmp/h " }, platform: "linux", homeDir: "/home/me" })).toBe("/tmp/h");
    expect(resolveActSpaceHome({ env: { [ACTSPACE_HOME_ENV]: "C:/data/home" }, platform: "win32", homeDir: "C:\\Users\\me" })).toBe("C:\\data\\home");
  });

  it("rejects the legacy variables and names ACTSPACE_HOME in the message", () => {
    expect(() => resolveActSpaceHome({ env: { ACTSPACE_DATA_DIR: "/tmp/old" }, platform: "darwin", homeDir: "/Users/me" })).toThrow(/ACTSPACE_DATA_DIR.*ACTSPACE_HOME.*core-directory-layout\.md/s);
    expect(() => resolveActSpaceHome({ env: { ACTSPACE_HARNESS_HOME: "/tmp/old" }, platform: "darwin", homeDir: "/Users/me" })).toThrow(/ACTSPACE_HARNESS_HOME.*ACTSPACE_HOME/s);
    expect(() => resolveActSpaceHome({ explicit: "/tmp/x", env: { ACTSPACE_DATA_DIR: "/tmp/old" }, platform: "darwin", homeDir: "/Users/me" })).toThrow(/ACTSPACE_DATA_DIR/);
    expect(resolveActSpaceHome({ env: { ACTSPACE_DATA_DIR: "  ", ACTSPACE_HARNESS_HOME: "" }, platform: "darwin", homeDir: "/Users/me" })).toBe("/Users/me/.actspace");
  });
});

describe("resolveActSpaceDesktopDataRoot", () => {
  it("uses the same ActSpace directory on macOS as Electron userData", () => {
    expect(resolveActSpaceDesktopDataRoot({ platform: "darwin", homeDir: "/Users/me" })).toBe("/Users/me/Library/Application Support/ActSpace");
  });

  it("uses XDG data home on Linux, falling back to ~/.local/share", () => {
    expect(resolveActSpaceDesktopDataRoot({ env: { XDG_DATA_HOME: "/home/me/xdg" }, platform: "linux", homeDir: "/home/me" })).toBe("/home/me/xdg/ActSpace");
    expect(resolveActSpaceDesktopDataRoot({ env: { XDG_DATA_HOME: "relative" }, platform: "linux", homeDir: "/home/me" })).toBe("/home/me/.local/share/ActSpace");
    expect(resolveActSpaceDesktopDataRoot({ platform: "linux", homeDir: "/home/me" })).toBe("/home/me/.local/share/ActSpace");
  });

  it("uses the Windows roaming data directory", () => {
    expect(resolveActSpaceDesktopDataRoot({ env: { APPDATA: "C:\\Users\\me\\AppData\\Roaming" }, platform: "win32", homeDir: "C:\\Users\\me" })).toBe("C:\\Users\\me\\AppData\\Roaming\\ActSpace");
    expect(resolveActSpaceDesktopDataRoot({ platform: "win32", homeDir: "C:\\Users\\me" })).toBe("C:\\Users\\me\\AppData\\Roaming\\ActSpace");
  });

  it("uses ACTSPACE_DESKTOP_DATA_DIR and ignores it when blank", () => {
    expect(resolveActSpaceDesktopDataRoot({ env: { [ACTSPACE_DESKTOP_DATA_ENV]: "/tmp/desktop" }, platform: "darwin", homeDir: "/Users/me" })).toBe("/tmp/desktop");
    expect(resolveActSpaceDesktopDataRoot({ env: { [ACTSPACE_DESKTOP_DATA_ENV]: "  " }, platform: "darwin", homeDir: "/Users/me" })).toBe("/Users/me/Library/Application Support/ActSpace");
  });

  it("rejects the legacy variables", () => {
    expect(() => resolveActSpaceDesktopDataRoot({ env: { ACTSPACE_DATA_DIR: "/tmp/old" }, platform: "darwin", homeDir: "/Users/me" })).toThrow(/ACTSPACE_DATA_DIR.*ACTSPACE_HOME/s);
    expect(() => resolveActSpaceDesktopDataRoot({ env: { ACTSPACE_HARNESS_HOME: "/tmp/old" }, platform: "darwin", homeDir: "/Users/me" })).toThrow(/ACTSPACE_HARNESS_HOME.*ACTSPACE_HOME/s);
  });
});

describe("homePath and desktopPath", () => {
  it("joins with / on POSIX roots and splits nested entries", () => {
    expect(homePath("/Users/me/.actspace", "sessions")).toBe("/Users/me/.actspace/sessions");
    expect(homePath("/Users/me/.actspace/", "harnessRepo")).toBe("/Users/me/.actspace/harness/repo");
    expect(homePath("/Users/me/.actspace", "sessions", "s1", "events.jsonl")).toBe("/Users/me/.actspace/sessions/s1/events.jsonl");
    expect(homePath("/", "tmp")).toBe("/tmp");
  });

  it("joins with \\ on Windows roots", () => {
    expect(homePath("C:\\Users\\me\\.actspace", "pythonExtensions")).toBe("C:\\Users\\me\\.actspace\\runtime\\python-ext");
    expect(homePath("C:\\Users\\me\\.actspace", "harnessState", "a/b")).toBe("C:\\Users\\me\\.actspace\\harness\\state\\a\\b");
    expect(desktopPath("C:\\Users\\me\\AppData\\Roaming\\ActSpace", "logs", "desktop-v2.log")).toBe("C:\\Users\\me\\AppData\\Roaming\\ActSpace\\logs\\desktop-v2.log");
  });

  it("desktopPath resolves desktop entries", () => {
    expect(desktopPath("/d", "remoteHosts")).toBe("/d/remote-hosts.json");
    expect(desktopPath("/d", "tmp", "local-update")).toBe("/d/tmp/local-update");
  });
});

describe("layout tables", () => {
  it("pins every home layout entry", () => {
    expect({ ...HOME_LAYOUT }).toEqual({
      rules: "AGENTS.md",
      skills: "skills",
      prompts: "prompts",
      settings: "settings.json",
      computerUseApplications: "computer-use-applications.json",
      secrets: "secrets.json",
      workspaces: "workspaces.json",
      sessions: "sessions",
      artifacts: "artifacts",
      composerAttachments: "artifacts/composer-attachments",
      worktrees: "worktrees",
      harness: "harness",
      harnessRepo: "harness/repo",
      harnessWorktrees: "harness/worktrees",
      harnessState: "harness/state",
      harnessArtifacts: "harness/artifacts",
      harnessStats: "harness/stats",
      harnessEvolution: "harness/evolution",
      harnessEvolutionSettings: "harness/evolution/settings.json",
      harnessEvolutionState: "harness/evolution/state.json",
      harnessEvolutionRuns: "harness/evolution/runs",
      harnessEvolutionBaselines: "harness/evolution/baselines",
      harnessEvolutionEval: "harness/evolution/eval",
      harnessEvolutionTasks: "harness/evolution/tasks",
      agents: "agents",
  peerRoster: "peer-roster",
  peerCalls: "peer-calls.sqlite",
      spaces: "spaces",
      plugins: "plugins",
      pythonExtensions: "runtime/python-ext",
      harborRuntime: "runtime/harbor",
      cache: "cache",
      run: "run",
      tmp: "tmp",
    });
    expect(Object.isFrozen(HOME_LAYOUT)).toBe(true);
  });

  it("pins every desktop layout entry", () => {
    expect({ ...DESKTOP_LAYOUT }).toEqual({
      resourceMonitorWindow: "resource-monitor-window.json",
      startupTheme: "startup-theme.json",
      localUpdateConfig: "local-update.json",
      enginePaths: "engine-paths",
      remoteHosts: "remote-hosts.json",
      remoteHostCredentials: "remote-host-credentials.json",
      remoteSessionCache: "remote-session-cache",
      logs: "logs",
      tmp: "tmp",
    });
    expect(Object.isFrozen(DESKTOP_LAYOUT)).toBe(true);
  });
});
