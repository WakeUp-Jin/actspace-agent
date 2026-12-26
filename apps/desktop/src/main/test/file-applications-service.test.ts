import { DesktopRpc } from "../service";
import * as nodePath from "node:path";
import { isLexicallyInside } from "@actspace/shared";
function fixture(roots: AppDataRoots) {
  return new DesktopRpc({ async call(method, params) {
    const path = join(roots.workspaceRoot, String(params.relativePath));
    if (method !== "workspaces.resolvePath" || !isLexicallyInside(nodePath, roots.workspaceRoot, path, { includeRoot: false })) throw Error("outside workspace");
    return { path: await realpath(path) };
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
  nativeImage: { createFromDataURL: vi.fn() },
  shell: { openPath: vi.fn(), showItemInFolder: vi.fn() },
}));

import { dedupeMacApplications, listOpenWithChoices, listWorkspaceFileApplications, openWorkspaceFile, parseMacApplications } from "../file-applications-service";
import { FileOpenerStore } from "../file-openers";

const created: string[] = [];

afterEach(async () => {
  await Promise.all(created.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function makeRoots(): Promise<AppDataRoots> {
  const dataRoot = await mkdtemp(join(tmpdir(), "actspace-file-apps-"));
  created.push(dataRoot);
  const workspaceRoot = join(dataRoot, "workspace");
  await mkdir(join(workspaceRoot, "out"), { recursive: true });
  await writeFile(join(workspaceRoot, "out", "report.docx"), "doc");
  return { dataRoot, desktopRoot: join(dataRoot, "desktop"), sessionRoot: join(dataRoot, "sessions"), logRoot: join(dataRoot, "logs"), tmpRoot: join(dataRoot, "tmp"), defaultWorkspaceRoot: workspaceRoot, workspaceRoot };
}

const handlers = [
  { id: "/Applications/Word.app", name: "Microsoft Word", default: false, icon: "data:image/png;base64,AAA", bundle: "com.microsoft.Word", version: "16.1" },
  { id: "/Users/me/Library/Word.app", name: "Microsoft Word", default: false, icon: null, bundle: "com.microsoft.Word", version: "16.9" },
  { id: "/System/Applications/Pages.app", name: "Pages", default: true, icon: null, bundle: "com.apple.Pages", version: "14.0" },
  { id: "/Applications/Pages.app", name: "Pages", default: false, icon: null, bundle: "com.apple.Pages", version: "15.0" },
  { id: "/Applications/Tool.app", name: "Tool", default: false, icon: null, bundle: null, version: null },
];

describe("file applications service", () => {
  it("collapses duplicate app copies to the default, else the highest version, at the first position", () => {
    expect(dedupeMacApplications(parseMacApplications(handlers))).toEqual([
      { id: "/Users/me/Library/Word.app", name: "Microsoft Word", default: false },
      { id: "/System/Applications/Pages.app", name: "Pages", default: true },
      { id: "/Applications/Tool.app", name: "Tool", default: false },
    ]);
    expect(() => parseMacApplications([{ id: 1 }])).toThrow();
  });

  it("lists applications for workspace files and rejects paths outside the workspace", async () => {
    const roots = await makeRoots();
    const run = vi.fn(async () => JSON.stringify(handlers.slice(0, 1)));
    const result = await listWorkspaceFileApplications({ workspaceRoot: roots.workspaceRoot, relativePath: "out/report.docx" }, { platform: "darwin", run });
    expect(result).toEqual({ applications: [{ id: "/Applications/Word.app", name: "Microsoft Word", default: false, iconDataUrl: "data:image/png;base64,AAA" }] });
    const [, args] = run.mock.calls[0] as unknown as [string, string[]];
    expect(args.slice(-2)).toEqual([join(tmpdir(), "report.docx"), "icons"]);

    expect(await listWorkspaceFileApplications({ workspaceRoot: roots.workspaceRoot, relativePath: "../outside.docx" }, { platform: "darwin", run })).toEqual({ applications: [], error: "invalid_target" });
    expect(await listWorkspaceFileApplications({ workspaceRoot: roots.workspaceRoot, relativePath: "out/report.docx" }, { platform: "linux", run })).toEqual({ applications: [] });
  });

  it("opens with a registered application, the default app, or reveals the file", async () => {
    const roots = await makeRoots();
    const file = await realpath(join(roots.workspaceRoot, "out", "report.docx"));
    const run = vi.fn(async (command: string) => command.endsWith("osascript") ? JSON.stringify(handlers) : "");
    const openPath = vi.fn(async () => "");
    const showItemInFolder = vi.fn();
    const deps = { platform: "darwin" as const, run, openPath, showItemInFolder };
    const input = { workspaceRoot: roots.workspaceRoot, relativePath: "out/report.docx" };

    // 去重时被合并掉的副本仍然可以打开。
    expect(await openWorkspaceFile({ ...input, action: "open", applicationId: "/Applications/Word.app" }, fixture(roots), deps)).toEqual({ ok: true });
    expect(run).toHaveBeenLastCalledWith("/usr/bin/open", ["-a", "/Applications/Word.app", file]);
    expect(await openWorkspaceFile({ ...input, action: "open", applicationId: "/Applications/Evil.app" }, fixture(roots), deps)).toMatchObject({ ok: false, error: "not_registered" });
    expect(await openWorkspaceFile({ ...input, action: "open" }, fixture(roots), deps)).toEqual({ ok: true });
    expect(openPath).toHaveBeenCalledWith(file);
    // 实测：没有关联应用时 shell.openPath 返回错误串，映射为 no_application 供 renderer 弹兜底对话框。
    const noAppOpenPath = vi.fn(async () => "Failed to open path");
    expect(await openWorkspaceFile({ ...input, action: "open" }, fixture(roots), { ...deps, openPath: noAppOpenPath })).toMatchObject({ ok: false, error: "no_application", message: "Failed to open path" });
    expect(await openWorkspaceFile({ ...input, action: "reveal" }, fixture(roots), deps)).toEqual({ ok: true });
    expect(showItemInFolder).toHaveBeenCalledWith(file);
    expect(await openWorkspaceFile({ ...input, relativePath: "missing.docx", action: "reveal" }, fixture(roots), deps)).toMatchObject({ ok: false, error: "invalid_target" });
  });
});

describe("打开方式记忆", () => {
  async function setup() {
    const roots = await makeRoots();
    const file = await realpath(join(roots.workspaceRoot, "out", "report.docx"));
    let registered = handlers;
    const run = vi.fn(async (command: string, _args: string[]) => command.endsWith("osascript") ? JSON.stringify(registered) : "");
    const openPath = vi.fn(async () => "");
    const changes = vi.fn();
    const openers = new FileOpenerStore(roots.desktopRoot, changes);
    const deps = { platform: "darwin" as const, run, openPath, openers };
    const open = (applicationId?: string) => openWorkspaceFile(
      { workspaceRoot: roots.workspaceRoot, relativePath: "out/report.docx", action: "open", applicationId }, fixture(roots), deps);
    return { roots, file, run, openPath, changes, openers, deps, open, unregister: () => { registered = handlers.slice(2); } };
  }

  it("选过的应用按扩展名记住，重新读盘后仍然生效", async () => {
    const t = await setup();
    await t.open("/Applications/Word.app");
    expect(t.changes).toHaveBeenCalledWith({ docx: { id: "/Applications/Word.app", name: "Microsoft Word" } });
    t.run.mockClear();
    const reloaded = { ...t.deps, openers: new FileOpenerStore(t.roots.desktopRoot) };
    await openWorkspaceFile({ workspaceRoot: t.roots.workspaceRoot, relativePath: "out/report.docx", action: "open" }, fixture(t.roots), reloaded);
    expect(t.run).toHaveBeenLastCalledWith("/usr/bin/open", ["-a", "/Applications/Word.app", t.file]);
    expect(t.openPath).not.toHaveBeenCalled();
    expect((await listOpenWithChoices("/x/OTHER.DOCX", reloaded)).filter((app) => app.current).map((app) => app.name)).toEqual(["Microsoft Word"]);
  });

  it("选系统默认应用清掉记忆", async () => {
    const t = await setup();
    await t.open("/Applications/Word.app");
    await t.open("/System/Applications/Pages.app");
    expect(await t.openers.list()).toEqual({});
    await t.open();
    expect(t.openPath).toHaveBeenCalledWith(t.file);
  });

  it("记住的应用不再关联时退回系统默认，记忆保留", async () => {
    const t = await setup();
    await t.open("/Applications/Word.app");
    t.unregister();
    expect(await t.open()).toEqual({ ok: true });
    expect(t.openPath).toHaveBeenCalledWith(t.file);
    expect(Object.keys(await t.openers.list())).toEqual(["docx"]);
  });
});
