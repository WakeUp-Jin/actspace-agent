import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { nativeImage, shell } from "electron";
import type { AppDataRoots } from "../app-paths";
import { listWorkspaceOpenTools, loadNativeAppIcon, openWorkspaceInTool as openChecked } from "../workspace-open-service";

vi.mock("electron", () => ({ shell: { showItemInFolder: vi.fn(), openPath: vi.fn() }, nativeImage: { createThumbnailFromPath: vi.fn() } }));

function openWorkspaceInTool(input: Parameters<typeof openChecked>[0], roots: AppDataRoots, runner: Parameters<typeof openChecked>[3], platform = process.platform) {
  return openChecked(input, roots, join(input.workspaceRoot ?? roots.defaultWorkspaceRoot, input.relativePath ?? ""), runner, platform);
}

const created: string[] = [];

afterEach(async () => {
  vi.clearAllMocks();
  await Promise.all(created.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

async function makeRoots(): Promise<AppDataRoots> {
  const workspaceRoot = await mkdtemp(join(tmpdir(), "actspace-open-"));
  created.push(workspaceRoot);
  return {
    dataRoot: workspaceRoot,
    desktopRoot: join(workspaceRoot, "desktop"),
    sessionRoot: join(workspaceRoot, "sessions"),
    logRoot: join(workspaceRoot, "logs"),
    tmpRoot: join(workspaceRoot, "tmp"),
    defaultWorkspaceRoot: workspaceRoot,
    workspaceRoot,
  };
}

describe("workspace open service", () => {
  it("reads each app icon once and retries only after a failure", async () => {
    const thumbnail = vi.mocked(nativeImage.createThumbnailFromPath);
    thumbnail.mockRejectedValueOnce(new Error("no preview"));
    expect(await loadNativeAppIcon({ bundlePath: "/Applications/Icon.app" })).toBeUndefined();
    thumbnail.mockResolvedValue({ isEmpty: () => false, toDataURL: () => "data:image/png;base64,icon" } as never);
    expect(await loadNativeAppIcon({ bundlePath: "/Applications/Icon.app" })).toBe("data:image/png;base64,icon");
    expect(await loadNativeAppIcon({ bundlePath: "/Applications/Icon.app" })).toBe("data:image/png;base64,icon");
    expect(thumbnail).toHaveBeenCalledTimes(2);
  });

  it("returns the macOS tool catalog", async () => {
    const runner = vi.fn(async () => ({ ok: true }));
    const loadIcon = vi.fn(async () => "data:image/png;base64,native");
    const result = await listWorkspaceOpenTools(runner, loadIcon, "darwin");

    expect(result.tools.map((tool) => tool.id)).toEqual(["vscode", "cursor", "finder", "terminal", "iterm2"]);
    expect(result.tools.map((tool) => tool.label)).toEqual(["VS Code", "Cursor", "Finder", "Terminal", "iTerm2"]);
    if (process.platform === "darwin") {
      expect(result.tools.find((tool) => tool.id === "finder")?.iconDataUrl).toBe("data:image/png;base64,native");
      expect(loadIcon).toHaveBeenCalledWith({
        bundlePath: "/System/Library/CoreServices/Finder.app",
        iconPath: "/System/Library/CoreServices/Finder.app/Contents/Resources/Finder.icns",
      });
    }
  });

  it.each([
    ["win32", "文件资源管理器"],
    ["linux", "文件管理器"],
  ] as const)("only offers the system file manager on %s and reveals the checked target without launching it", async (platform, label) => {
    const roots = await makeRoots();
    const runner = vi.fn(async () => ({ ok: true }));
    const relativePath = "中文 文件.exe";
    const target = join(roots.workspaceRoot, relativePath);
    await writeFile(target, "fixture");
    expect(await listWorkspaceOpenTools(runner, undefined, platform)).toEqual({ tools: [{ id: "finder", label, available: true }] });
    const input = { toolId: "finder" as const, relativePath };
    expect(await openChecked(input, roots, target, runner, platform)).toMatchObject({ ok: true, relativePath });
    expect(shell.showItemInFolder).toHaveBeenCalledWith(target);
    expect(await openChecked({ ...input, relativePath: "../outside" }, roots, target, runner, platform)).toMatchObject({ error: "escapes_root" });
    expect(shell.showItemInFolder).toHaveBeenCalledTimes(1);
    vi.mocked(shell.showItemInFolder).mockImplementationOnce(() => { throw new Error("Unavailable"); });
    expect(await openChecked(input, roots, target, runner, platform)).toMatchObject({ ok: false, error: "open_failed" });
    expect(shell.openPath).not.toHaveBeenCalled();
    expect(runner).not.toHaveBeenCalled();
  });

  it.each(["win32", "linux"] as const)("opens the workspace and its directories on %s and checks shell errors", async platform => {
    const roots = await makeRoots();
    const folder = join(roots.workspaceRoot, "子目录");
    await mkdir(folder);
    const runner = vi.fn();
    vi.mocked(shell.openPath).mockResolvedValue("");
    const input = { toolId: "finder" as const };
    expect(await openWorkspaceInTool(input, roots, runner, platform)).toMatchObject({ ok: true });
    expect(await openWorkspaceInTool({ ...input, relativePath: "子目录" }, roots, runner, platform)).toMatchObject({ ok: true });
    expect(vi.mocked(shell.openPath).mock.calls).toEqual([[roots.workspaceRoot], [folder]]);
    vi.mocked(shell.openPath).mockResolvedValueOnce("Access denied");
    expect(await openWorkspaceInTool(input, roots, runner, platform)).toMatchObject({ ok: false, error: "open_failed" });
    expect(shell.showItemInFolder).not.toHaveBeenCalled();
    expect(runner).not.toHaveBeenCalled();
  });

  it("opens only the mapped app with the validated workspace", async () => {
    const roots = await makeRoots();
    const runner = vi.fn(async () => ({ ok: true }));

    const result = await openWorkspaceInTool({ toolId: "cursor" }, roots, runner);

    if (process.platform !== "darwin") {
      expect(result.error).toBe("unsupported_platform");
      return;
    }
    expect(result.ok).toBe(true);
    expect(runner).toHaveBeenNthCalledWith(1, ["-Ra", "Cursor"]);
    expect(runner).toHaveBeenNthCalledWith(2, ["-a", "Cursor", roots.workspaceRoot]);
  });

  it("does not invoke open for a missing workspace", async () => {
    const roots = await makeRoots();
    const runner = vi.fn(async () => ({ ok: true }));

    const result = await openWorkspaceInTool({ workspaceRoot: join(roots.workspaceRoot, "missing"), toolId: "finder" }, roots, runner);

    expect(result).toMatchObject({ ok: false, error: "invalid_workspace" });
    expect(runner).not.toHaveBeenCalled();
  });

  describe("opening a file inside the workspace", () => {
    /** 每个工具接受的目标形态不同，所以按工具分别锁住实际传给 `open` 的参数。 */
    it("hands the file itself to an editor on macOS", async () => {
      const roots = await makeRoots();
      await mkdir(join(roots.workspaceRoot, "src"), { recursive: true });
      await writeFile(join(roots.workspaceRoot, "src", "main.ts"), "export const x = 1;\n");
      const runner = vi.fn(async () => ({ ok: true }));

      const result = await openWorkspaceInTool(
        { toolId: "cursor", relativePath: "src/main.ts" },
        roots,
        runner,
        "darwin",
      );

      expect(result).toMatchObject({ ok: true, relativePath: "src/main.ts" });
      expect(runner).toHaveBeenLastCalledWith(["-a", "Cursor", join(roots.workspaceRoot, "src", "main.ts")]);
    });

    it("reveals a file in Finder instead of running it", async () => {
      const roots = await makeRoots();
      await writeFile(join(roots.workspaceRoot, "notes.md"), "# hi\n");
      const runner = vi.fn(async () => ({ ok: true }));

      // `open -a Finder <file>` 会用默认应用打开这个文件；`-R` 才是「在 Finder 里定位」。
      await openWorkspaceInTool({ toolId: "finder", relativePath: "notes.md" }, roots, runner, "darwin");

      expect(runner).toHaveBeenLastCalledWith(["-R", join(roots.workspaceRoot, "notes.md")]);
    });

    it("gives a terminal the containing directory on macOS", async () => {
      const roots = await makeRoots();
      await mkdir(join(roots.workspaceRoot, "src"), { recursive: true });
      await writeFile(join(roots.workspaceRoot, "src", "main.ts"), "export const x = 1;\n");
      const runner = vi.fn(async () => ({ ok: true }));

      await openWorkspaceInTool({ toolId: "terminal", relativePath: "src/main.ts" }, roots, runner, "darwin");

      expect(runner).toHaveBeenLastCalledWith(["-a", "Terminal", join(roots.workspaceRoot, "src")]);
    });

    it("refuses a target outside the workspace root without calling open", async () => {
      const roots = await makeRoots();
      const runner = vi.fn(async () => ({ ok: true }));

      const result = await openWorkspaceInTool(
        { toolId: "cursor", relativePath: "../../etc/hosts" },
        roots,
        runner,
      );

      expect(result).toMatchObject({ ok: false, error: "escapes_root" });
      expect(runner).not.toHaveBeenCalled();
    });

    it("does not mistake a name that starts with two dots for a way out of the workspace", async () => {
      const roots = await makeRoots();
      await writeFile(join(roots.workspaceRoot, "..notes.md"), "notes\n");
      const runner = vi.fn(async () => ({ ok: true }));

      const result = await openWorkspaceInTool({ toolId: "cursor", relativePath: "..notes.md" }, roots, runner);

      if (process.platform !== "darwin") {
        expect(result).toMatchObject({ ok: false, error: "unsupported_platform", relativePath: "..notes.md" });
        return;
      }
      expect(result.ok).toBe(true);
      expect(runner).toHaveBeenLastCalledWith(["-a", "Cursor", join(roots.workspaceRoot, "..notes.md")]);
    });

    it("refuses a target that does not exist without calling open", async () => {
      const roots = await makeRoots();
      const runner = vi.fn(async () => ({ ok: true }));

      const result = await openWorkspaceInTool({ toolId: "cursor", relativePath: "nope.ts" }, roots, runner);

      expect(result).toMatchObject({ ok: false, error: "invalid_workspace" });
      expect(runner).not.toHaveBeenCalled();
    });
  });
});
