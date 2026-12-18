import { stat } from "node:fs/promises";
import * as nodePath from "node:path";
import { isLexicallyInside } from "@actspace/shared";
import { shell } from "electron";
import { DesktopRpc } from "../service";
function fixture(roots: AppDataRoots) {
  return new DesktopRpc({ async call(method, params) {
    const path = join(roots.workspaceRoot, String(params.relativePath));
    if (method === "workspaces.resolvePath") return { path: await realpath(path).catch(() => path) };
    if (method !== "workspaces.statFile" || !isLexicallyInside(nodePath, roots.workspaceRoot, path, { includeRoot: false })) return { error: "escapes_root" };
    return stat(path).catch(() => ({ error: "not_found" }));
  } });
}
import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AppDataRoots } from "../app-paths";

vi.mock("electron", () => ({
  clipboard: { write: vi.fn(async () => undefined), writeText: vi.fn(async () => undefined) },
  ClipboardItem: class { constructor(public readonly items: Record<string, unknown>) {} },
  Menu: { buildFromTemplate: vi.fn() },
  nativeImage: { createFromDataURL: vi.fn(() => ({ isEmpty: () => false })) },
  shell: { openExternal: vi.fn(), openPath: vi.fn(), showItemInFolder: vi.fn() },
}));

import { createArtifactContextMenuTemplate, resolveArtifactContextTarget } from "../artifact-context-menu-service";

const created: string[] = [];

afterEach(async () => {
  await Promise.all(created.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function makeRoots(): Promise<AppDataRoots> {
  const dataRoot = await mkdtemp(join(tmpdir(), "actspace-artifact-menu-"));
  created.push(dataRoot);
  return {
    dataRoot,
    desktopRoot: join(dataRoot, "desktop"),
    sessionRoot: join(dataRoot, "sessions"),
    logRoot: join(dataRoot, "logs"),
    tmpRoot: join(dataRoot, "tmp"),
    defaultWorkspaceRoot: join(dataRoot, "workspace"),
    workspaceRoot: join(dataRoot, "workspace"),
  };
}

describe("artifact context menu service", () => {
  it("resolves workspace files but rejects traversal outside the workspace", async () => {
    const roots = await makeRoots();
    const filePath = join(roots.workspaceRoot, "docs", "report.md");
    await mkdir(join(roots.workspaceRoot, "docs"), { recursive: true });
    await writeFile(filePath, "report", "utf8");
    const outsidePath = join(roots.dataRoot, "outside.md");
    await writeFile(outsidePath, "outside", "utf8");

    const inside = await resolveArtifactContextTarget(
      { kind: "workspace_file", workspaceRoot: roots.workspaceRoot, relativePath: "docs/report.md" },
      fixture(roots),
    );
    const outside = await resolveArtifactContextTarget(
      { kind: "workspace_file", workspaceRoot: roots.workspaceRoot, relativePath: "../outside.md" },
      fixture(roots),
    );

    expect(inside?.path).toBe(await realpath(filePath));
    expect(outside).toBeNull();
  });

  it("does not resolve session images through the retired v1 path layout", async () => {
    const roots = await makeRoots();
    const target = await resolveArtifactContextTarget(
      { kind: "session_image", sessionId: "session-1", artifactPath: "generated-01.png" },
      fixture(roots),
    );

    expect(target).toBeNull();
  });

  it("uses image-specific and file-specific copy menu labels", () => {
    const imageLabels = createArtifactContextMenuTemplate({
      kind: "session_image",
      path: "/tmp/generated.png",
      size: 4,
      sessionImageDataUrl: "data:image/png;base64,AAAA",
    }).map((item) => item.label);
    const fileMenu = createArtifactContextMenuTemplate({
      kind: "workspace_file",
      path: "/tmp/report.md",
      size: 6,
    });

    expect(imageLabels).toContain("Copy image");
    expect(fileMenu.map((item) => item.label)).toContain("Copy file contents");
    const label = process.platform === "darwin" ? "在 Finder 中显示" : process.platform === "win32" ? "在文件资源管理器中显示" : "在文件管理器中显示";
    const reveal = fileMenu.find((item) => item.label === label);
    expect(reveal).toBeDefined();
    (reveal!.click as () => void)();
    expect(shell.showItemInFolder).toHaveBeenCalledWith("/tmp/report.md");
    expect(shell.openPath).not.toHaveBeenCalled();
  });
});
