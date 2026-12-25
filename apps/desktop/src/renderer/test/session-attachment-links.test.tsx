import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { MessageBlock, WorkspaceStatFileResult } from "@actspace/shared";
import { useWorkspaceFileLinks } from "../components/conversation/use-workspace-file-links";
import { UserMessage } from "../components/messages/UserMessage";
import { WorkspaceOperationBar } from "../components/right-panel/WorkspaceOperationBar";
import { findSessionAttachment } from "../session/session-attachments";
import { createTranscriptStore, TranscriptStoreProvider } from "../session/transcript-context";
import { ActiveSessionContext, type ActiveSessionValue } from "../session/active-session-context";
import type { RightPanelTab } from "../components/right-panel/RightPanelContext";
import { setupBridge } from "./helpers/bridge";

const openTab = vi.fn();
vi.mock("../components/right-panel/RightPanelContext", async (original) => ({
  ...(await original<typeof import("../components/right-panel/RightPanelContext")>()),
  useRightPanel: () => ({ openTab, replaceTab: vi.fn() }),
}));
vi.mock("../target/run-target-context", async (original) => ({
  ...(await original<typeof import("../target/run-target-context")>()),
  useRunTargetContext: () => ({ target: { kind: "local" }, selectedWorkspaceRoot: "/ws" }),
}));

const NAME = "usage-events-2026-12-24.csv";
const user = (id: string, artifactId: string, name = NAME): Extract<MessageBlock, { kind: "user" }> => ({
  kind: "user", id, content: "看看", createdAt: "2026-12-24T00:00:00.000Z",
  attachments: [{ id: artifactId, path: artifactId, kind: "file", name }],
});

describe("findSessionAttachment", () => {
  it("takes the latest attachment with exactly that name", () => {
    const messages = [user("1", "old"), user("2", "new"), user("3", "other", `x-${NAME}`)];
    expect(findSessionAttachment("s", messages, NAME)).toEqual({ artifactId: "new", name: NAME });
    expect(findSessionAttachment("s", messages, "usage-events.csv")).toBeUndefined();
  });

  it("ignores attachments that are not stored yet", () => {
    const pending = { ...user("1", "a"), attachments: [{ id: "att_1", path: "/Users/me/x.csv", kind: "file" as const, name: NAME }] };
    expect(findSessionAttachment("s", [pending], NAME)).toBeUndefined();
  });
});

function Link({ path }: { path: string }) {
  const { openWorkspaceFile } = useWorkspaceFileLinks();
  return <button type="button" onClick={() => openWorkspaceFile(path)}>点开</button>;
}

async function click(path: string, options: { inWorkspace?: boolean; messages?: MessageBlock[] } = {}) {
  openTab.mockClear();
  const openFile = vi.fn(async () => options.inWorkspace ? { ok: true as const } : { ok: false as const, error: "invalid_target" as const, message: "missing" });
  const stat = vi.fn(async ({ relativePath }: { relativePath: string }): Promise<WorkspaceStatFileResult> => ({ relativePath, size: 0, mtimeMs: 0, error: "not_found" }));
  const openAttachment = vi.fn(async () => ({ ok: true as const }));
  setupBridge({ "workspaces.openFile": openFile, "workspaces.statFile": stat, "sessions.openAttachment": openAttachment });
  render(
    <ActiveSessionContext.Provider value={{ sessionId: "s" } as ActiveSessionValue}>
      <TranscriptStoreProvider store={createTranscriptStore(options.messages ?? [user("1", "art-1")])}><Link path={path} /></TranscriptStoreProvider>
    </ActiveSessionContext.Provider>,
  );
  await userEvent.click(screen.getByRole("button", { name: "点开" }));
  return { openFile, openAttachment };
}

describe("clicking a file name in a reply", () => {
  it("opens the workspace file when it exists", async () => {
    const { openFile, openAttachment } = await click(NAME, { inWorkspace: true });
    await waitFor(() => expect(openFile).toHaveBeenCalled());
    expect(openAttachment).not.toHaveBeenCalled();
    expect(openTab).not.toHaveBeenCalled();
  });

  it("opens the attachment of the same name when the workspace has none", async () => {
    const { openAttachment } = await click(NAME);
    await waitFor(() => expect(openAttachment).toHaveBeenCalledWith({ sessionId: "s", artifactId: "art-1", action: "open" }));
    expect(openTab).not.toHaveBeenCalled();
  });

  it("says the file does not exist, without an external open menu, when there is neither", async () => {
    const { openAttachment } = await click("nothing.csv");
    await waitFor(() => expect(openTab).toHaveBeenCalled());
    const tab = openTab.mock.calls[0]![0] as RightPanelTab;
    expect(tab).toMatchObject({ kind: "text", content: "文件不存在或已被移动。", unavailable: true });
    expect(openAttachment).not.toHaveBeenCalled();
    render(<WorkspaceOperationBar activeTab={tab} workspaceRoot="/ws" />);
    expect(screen.queryByRole("button", { name: "在外部应用中打开" })).toBeNull();
  });
});

describe("user message file card", () => {
  it("opens the stored attachment by session and artifact id only", async () => {
    const openAttachment = vi.fn(async () => ({ ok: true as const }));
    setupBridge({ "sessions.openAttachment": openAttachment });
    render(<UserMessage message={user("1", "art-1")} sessionId="s" />);
    await userEvent.click(screen.getByRole("button", { name: `Attached file ${NAME}` }));
    expect(openAttachment).toHaveBeenCalledWith({ sessionId: "s", artifactId: "art-1", action: "open" });
  });

  it("reports a failure", async () => {
    setupBridge({ "sessions.openAttachment": async () => ({ ok: false, error: "invalid_target", message: "gone" }) });
    render(<UserMessage message={user("1", "art-1")} sessionId="s" />);
    await userEvent.click(screen.getByRole("button", { name: `Attached file ${NAME}` }));
    expect(await screen.findByRole("alert")).toHaveTextContent("无法打开这个文件。");
  });

  it("stays a plain card in remote sessions", async () => {
    const { encodeSessionLocator } = await import("@actspace/shared/session-locator");
    render(<UserMessage message={user("1", "art-1")} sessionId={encodeSessionLocator({ hostId: "h", sessionId: "s" })} />);
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.getByLabelText(`Attached file ${NAME}`)).toBeInTheDocument();
  });
});
