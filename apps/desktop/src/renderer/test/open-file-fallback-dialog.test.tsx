import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { WorkspaceFileApplication, WorkspaceOpenTool } from "@actspace/shared";
import { OpenFileFallbackProvider, useOpenSessionAttachment, useOpenWorkspacePath } from "../components/files/open-file-fallback-context";
import { clearFileApplicationsCache } from "../components/turn-tail/useFileApplications";
import { setupBridge } from "./helpers/bridge";

const APPS: WorkspaceFileApplication[] = [
  { id: "/Applications/Xcode.app", name: "Xcode", default: false },
  { id: "/System/Applications/TextEdit.app", name: "TextEdit", default: false },
];

function Trigger({ path = "src/main.go" }: { path?: string }) {
  const openPath = useOpenWorkspacePath();
  return <button type="button" onClick={() => void openPath({ workspaceRoot: "/ws", relativePath: path, openTab: vi.fn() })}>点开</button>;
}

function install({ applications = APPS, tools = [] as WorkspaceOpenTool[], noApp = true }: { applications?: WorkspaceFileApplication[]; tools?: WorkspaceOpenTool[]; noApp?: boolean } = {}) {
  const openFile = vi.fn(async (input: { action: string; applicationId?: string }) =>
    noApp && input.action === "open" && !input.applicationId ? { ok: false, error: "no_application" as const, message: "Failed to open path" } : { ok: true });
  setupBridge({
    "workspaces.openFile": openFile,
    "workspaces.listFileApplications": async () => ({ applications }),
    "workspaces.listOpenTools": async () => ({ tools }),
  });
  return openFile;
}

async function openDialog(path?: string) {
  render(<OpenFileFallbackProvider><Trigger path={path} /></OpenFileFallbackProvider>);
  await userEvent.click(screen.getByRole("button", { name: "点开" }));
  return screen.findByRole("dialog");
}

beforeEach(() => {
  clearFileApplicationsCache();
  vi.stubGlobal("navigator", { ...navigator, platform: "MacIntel" });
});

describe("OpenFileFallbackDialog", () => {
  it("does not appear when the system opens the file", async () => {
    install({ noApp: false });
    render(<OpenFileFallbackProvider><Trigger /></OpenFileFallbackProvider>);
    await userEvent.click(screen.getByRole("button", { name: "点开" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("shows the title, the application list and the Finder action", async () => {
    install();
    const dialog = await openDialog();
    expect(dialog).toHaveTextContent("没有可以打开「main.go」的应用");
    expect(await screen.findByRole("button", { name: "Xcode" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "TextEdit" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "在 Finder 中显示" })).toBeInTheDocument();
  });

  it("hides the application list when no application is associated", async () => {
    install({ applications: [] });
    await openDialog();
    expect(screen.getByRole("button", { name: "在 Finder 中显示" })).toBeInTheDocument();
    expect(screen.queryByText("选择应用打开")).toBeNull();
  });

  it("opens with the chosen application and closes", async () => {
    const openFile = install();
    await openDialog();
    await userEvent.click(await screen.findByRole("button", { name: "TextEdit" }));
    await waitFor(() => expect(openFile).toHaveBeenLastCalledWith({ workspaceRoot: "/ws", relativePath: "src/main.go", action: "open", applicationId: "/System/Applications/TextEdit.app" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it.each([
    ["MacIntel", "在 Finder 中显示"],
    ["Win32", "在文件资源管理器中显示"],
    ["Linux x86_64", "在文件管理器中显示"],
  ])("reveals the file on %s and closes", async (platform, label) => {
    vi.stubGlobal("navigator", { ...navigator, platform });
    const openFile = install();
    const relativePath = platform === "Win32" ? "中文 目录\\main.go" : "src/main.go";
    expect(await openDialog(relativePath)).toHaveTextContent("没有可以打开「main.go」的应用");
    await userEvent.click(screen.getByRole("button", { name: label }));
    await waitFor(() => expect(openFile).toHaveBeenLastCalledWith({ workspaceRoot: "/ws", relativePath, action: "reveal" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("recommends VS Code with a download link only when it is not installed", async () => {
    install({ tools: [{ id: "vscode", label: "VS Code", available: false }] });
    await openDialog();
    const link = await screen.findByRole("link", { name: "VS Code" });
    expect(link).toHaveAttribute("href", "https://code.visualstudio.com/");
    expect(screen.getByText(/推荐安装/)).toBeInTheDocument();
  });

  it("does not recommend VS Code when it is installed", async () => {
    install({ tools: [{ id: "vscode", label: "VS Code", available: true }] });
    await openDialog();
    await screen.findByRole("button", { name: "Xcode" });
    expect(screen.queryByText(/推荐安装/)).toBeNull();
  });

  it("keeps the dialog open and explains when the chosen application fails", async () => {
    const openFile = vi.fn(async (input: { applicationId?: string }) => input.applicationId ? { ok: false, error: "open_failed" as const } : { ok: false, error: "no_application" as const });
    setupBridge({ "workspaces.openFile": openFile, "workspaces.listFileApplications": async () => ({ applications: APPS }), "workspaces.listOpenTools": async () => ({ tools: [] }) });
    await openDialog();
    await userEvent.click(await screen.findByRole("button", { name: "Xcode" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("无法用这个应用打开");
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });
});

describe("OpenFileFallbackDialog for a session attachment", () => {
  it("retries with the chosen application by session and artifact id", async () => {
    const openAttachment = vi.fn(async (input: { applicationId?: string }) =>
      input.applicationId ? { ok: true as const } : { ok: false as const, error: "no_application" as const, message: "" });
    setupBridge({
      "sessions.openAttachment": openAttachment,
      "workspaces.listFileApplications": async () => ({ applications: APPS }),
      "workspaces.listOpenTools": async () => ({ tools: [] }),
    });
    function Card() {
      const open = useOpenSessionAttachment();
      return <button type="button" onClick={() => void open({ sessionId: "s", artifactId: "a", name: "data.xyz" })}>点开</button>;
    }
    render(<OpenFileFallbackProvider><Card /></OpenFileFallbackProvider>);
    await userEvent.click(screen.getByRole("button", { name: "点开" }));
    await userEvent.click(await screen.findByRole("button", { name: "Xcode" }));
    expect(openAttachment).toHaveBeenLastCalledWith({ sessionId: "s", artifactId: "a", action: "open", applicationId: "/Applications/Xcode.app" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });
});
