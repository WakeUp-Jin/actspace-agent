import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { MessageBlock, SessionRecord } from "@actspace/shared";
import { encodeSessionLocator } from "@actspace/shared/session-locator";
import { SpaceFileScope } from "../components/space/session/SpaceFileScope";
import { useSpaceOpeners } from "../components/space/session/use-space-openers";
import { TurnPrompt } from "../components/conversation/TurnView";
import { COORD_TAB } from "../components/space/model/space-selectors";
import { previewTabsOf, spaceRightPanel } from "../components/space/model/space-right-panel";
import { panelOf, selectSpaceUi, viewStore } from "../components/space/model/view-store";
import { useWorkspaceFileLinks } from "../components/conversation/use-workspace-file-links";
import { groupMessagesIntoTurns } from "../components/conversation/turns";
import { setupBridge, type BridgeOverrides } from "./helpers/bridge";

/** Space 一个标签里点文件要用的会话、执行根、附件、远端读取方式，都按这个标签自己的会话算。 */

const SPACE = "spc_test";
const record = (workspaceRoot: string | undefined, worktreeRoot?: string) => ({
  meta: { workspaceRoot, ...(worktreeRoot ? { worktree: { workspaceRoot: worktreeRoot } } : {}) },
}) as unknown as SessionRecord;

const messages: MessageBlock[] = [
  {
    kind: "user", id: "u1", content: "看看", createdAt: "2026-12-25T00:00:00.000Z",
    attachments: [
      { id: "art-space", path: "art-space", kind: "file", name: "usage.csv" },
      { id: "att_2", path: "/tmp/shot.png", kind: "image", name: "shot.png", previewUrl: "data:image/png;base64,x" },
    ],
  },
];

function Link({ path }: { path: string }) {
  const { openWorkspaceFile } = useWorkspaceFileLinks();
  return <button type="button" onClick={() => openWorkspaceFile(path)}>点开</button>;
}

function Prompt({ turn }: { turn: ReturnType<typeof groupMessagesIntoTurns>[number] }) {
  const openers = useSpaceOpeners("ses-space");
  return <TurnPrompt turn={turn} editable={false} sessionId="ses-space" onOpenAttachmentPreview={openers.openAttachment} />;
}

function renderScope(children: React.ReactNode, sessionId = "ses-space", session = record("/space/root")) {
  render(
    <SpaceFileScope spaceId={SPACE} tabKey={COORD_TAB} sessionId={sessionId} record={session} messages={messages}>{children}</SpaceFileScope>,
  );
}

function bridge(overrides: BridgeOverrides = {}) {
  const openFile = vi.fn(async () => ({ ok: false as const, error: "invalid_target" as const, message: "missing" }));
  const statFile = vi.fn(async ({ relativePath }: { relativePath: string }) => ({ relativePath, size: 0, mtimeMs: 0, error: "not_found" as const }));
  setupBridge({ "workspaces.openFile": openFile, "workspaces.statFile": statFile, ...overrides });
  return { openFile, statFile };
}

const opened = () => spaceRightPanel(SPACE, COORD_TAB).getValue().tabs;
const click = () => userEvent.click(screen.getByRole("button", { name: "点开" }));

beforeEach(() => act(() => viewStore.reset()));

describe("SpaceFileScope", () => {
  it("按工作树里的执行根找文件；找不到时打开这个会话自己的同名附件", async () => {
    const openAttachment = vi.fn(async () => ({ ok: true as const }));
    const { openFile } = bridge({ "sessions.openAttachment": openAttachment });
    renderScope(<Link path="usage.csv" />, "ses-space", record("/space/root", "/space/worktree"));
    await click();
    await waitFor(() => expect(openAttachment).toHaveBeenCalledWith({ sessionId: "ses-space", artifactId: "art-space", action: "open" }));
    expect(openFile).toHaveBeenCalledWith(expect.objectContaining({ workspaceRoot: "/space/worktree" }));
  });

  it("远端成员沿用远端读取，不读本机工作区", async () => {
    const call = vi.fn(async () => ({ id: "art-remote" }));
    const preview = vi.fn(async () => ({ name: "notes.md", text: "远端内容" }));
    const { openFile } = bridge({ "hosts.call": call, "hosts.preview": preview });
    renderScope(<Link path="notes.md" />, encodeSessionLocator({ hostId: "ev2", sessionId: "s" }));
    await click();
    await waitFor(() => expect(opened().length).toBe(1));
    expect(call).toHaveBeenCalledWith(expect.objectContaining({ hostId: "ev2", method: "files.reference" }));
    expect(openFile).not.toHaveBeenCalled();
    expect(opened()[0]).toMatchObject({ kind: "text", title: "notes.md", content: "远端内容" });
  });

  it("点自己发的图片附件：开这个标签的预览标签", async () => {
    bridge();
    const [turn] = groupMessagesIntoTurns(messages);
    renderScope(<Prompt turn={turn!} />);
    await userEvent.click(screen.getByRole("button", { name: /shot\.png/ }));
    expect(previewTabsOf(opened())).toEqual([expect.objectContaining({ kind: "image", title: "shot.png" })]);
    expect(panelOf(selectSpaceUi(viewStore.getState(), SPACE), COORD_TAB).active).toBe("preview:composer-attachment:att_2");
    expect(viewStore.getState().panelOpen).toBe(true);
  });
});
