import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { MessageBlock, SessionRecord } from "@actspace/shared";
import { encodeSessionLocator } from "@actspace/shared/session-locator";
import { SpaceFileScope } from "../components/space/session/SpaceFileScope";
import { useSpaceOpeners } from "../components/space/session/use-space-openers";
import { MarkdownLink } from "../components/messages/markdown/MarkdownLink";
import { TurnOutputArtifacts } from "../components/messages/TurnOutputArtifacts";
import { TurnPrompt } from "../components/conversation/TurnView";
import { COORD_TAB } from "../components/space/model/space-selectors";
import { previewTabsOf, spaceRightPanel } from "../components/space/model/space-right-panel";
import { panelOf, selectSpaceUi, viewActions, viewStore } from "../components/space/model/view-store";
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
  return render(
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
    renderScope(<Link path="draft/notes.md" />, encodeSessionLocator({ hostId: "ev2", sessionId: "s" }));
    await click();
    await waitFor(() => expect(opened().length).toBe(1));
    expect(call).toHaveBeenCalledWith(expect.objectContaining({ hostId: "ev2", method: "files.reference" }));
    expect(openFile).not.toHaveBeenCalled();
    expect(opened()[0]).toMatchObject({ kind: "text", title: "notes.md", content: "远端内容", displayPath: "draft/notes.md" });
    expect(opened()[0]).not.toHaveProperty("relativePath");
  });

  it("远端文件双击后收起右栏，文件在后台保留且不改动原来的选择", async () => {
    viewActions.openSpace(SPACE);
    const pending = Promise.withResolvers<void>();
    const preview = vi.fn(async () => { await pending.promise; return { name: "logo.png", dataUrl: "data:image/png;base64,AAAA" }; });
    bridge({ "hosts.call": async () => ({ id: "art-remote" }), "hosts.preview": preview });
    renderScope(<MarkdownLink href="final/logo.png">查看文件</MarkdownLink>, encodeSessionLocator({ hostId: "ev2", sessionId: "s" }));
    await userEvent.dblClick(screen.getByRole("link", { name: "查看文件" }));
    expect(preview).toHaveBeenCalledTimes(1);
    act(() => viewActions.setPanelOpen(false));
    await act(async () => { pending.resolve(); await pending.promise; });
    expect(viewStore.getState().panelOpen).toBe(false);
    expect(panelOf(selectSpaceUi(viewStore.getState(), SPACE), COORD_TAB).active).toBe("members");
    expect(previewTabsOf(opened())).toEqual([expect.objectContaining({ kind: "image", displayPath: "final/logo.png" })]);
    expect(spaceRightPanel(SPACE, COORD_TAB).getValue().temporaryPreviewId).toBeNull();
  });

  it.each([false, true])("远端读取先点后到时不抢焦点（双击保留 %s）", async (keep) => {
    let finish!: () => void;
    const slow = new Promise<void>((resolve) => { finish = resolve; });
    const preview = vi.fn(async () => { await slow; return { name: "notes.txt", text: "远端内容" }; });
    bridge({ "hosts.call": async () => ({ id: "art-remote" }), "hosts.preview": preview });
    renderScope(<MarkdownLink href="notes.txt">查看文件</MarkdownLink>, encodeSessionLocator({ hostId: "ev2", sessionId: "s" }));
    const link = screen.getByRole("link", { name: "查看文件" });
    const user = userEvent.setup();
    if (keep) await user.dblClick(link);
    else await user.click(link);
    expect(preview).toHaveBeenCalledTimes(1);

    const store = spaceRightPanel(SPACE, COORD_TAB);
    act(() => store.getValue().openTab({ id: "b", title: "b", kind: "image", src: "" }));
    await act(async () => { finish(); await slow; });
    expect(previewTabsOf(opened()).map((tab) => tab.title)).toEqual(keep ? ["b", "notes.txt"] : ["b"]);
    expect(store.getValue().temporaryPreviewId).toBe("b");
    expect(panelOf(selectSpaceUi(viewStore.getState(), SPACE), COORD_TAB).active).toBe("preview:b");
  });

  it("切换成员卸载了原消息后，已双击的文件只留在原成员后台", async () => {
    viewActions.openSpace(SPACE);
    const pending = Promise.withResolvers<void>();
    bridge({
      "hosts.call": async () => ({ id: "remote" }),
      "hosts.preview": async () => { await pending.promise; return { name: "notes.txt", text: "远端内容" }; },
    });
    const scope = renderScope(<MarkdownLink href="notes.txt">查看文件</MarkdownLink>, encodeSessionLocator({ hostId: "ev2", sessionId: "s" }));
    await userEvent.dblClick(screen.getByRole("link", { name: "查看文件" }));
    act(() => viewActions.openTab(SPACE, "other"));
    scope.unmount();
    await act(async () => { pending.resolve(); await pending.promise; });
    expect(opened().map((item) => item.title)).toEqual(["notes.txt"]);
    expect(panelOf(selectSpaceUi(viewStore.getState(), SPACE), COORD_TAB).active).toBe("members");
    expect(spaceRightPanel(SPACE, "other").getValue().tabs).toHaveLength(0);
  });

  it("生成图读取中双击，保留同一次读取的结果", async () => {
    let finish!: () => void;
    const slow = new Promise<void>((resolve) => { finish = resolve; });
    const read = vi.fn(async () => {
      await slow;
      return { name: "screenshot.jpeg", relativePath: "shot", mimeType: "image/jpeg" as const, size: 68, dataUrl: "data:image/jpeg;base64,AAAA" };
    });
    bridge({ "sessions.readArtifact": read });
    const screenshot: MessageBlock = { kind: "tool", id: "shot", createdAt: "now", toolName: "browser_cua", title: "Screenshot", content: "Captured", artifacts: [{ type: "image", name: "截图", path: "shot", mimeType: "image/jpeg" }] };
    renderScope(<TurnOutputArtifacts messages={[screenshot]} sessionId="ses-space" />);
    await userEvent.dblClick(screen.getByRole("button", { name: "打开 截图" }));
    expect(read).toHaveBeenCalledTimes(1);
    await act(async () => { finish(); await slow; });
    expect(previewTabsOf(opened()).map((tab) => tab.title)).toEqual(["截图"]);
    expect(spaceRightPanel(SPACE, COORD_TAB).getValue().temporaryPreviewId).toBeNull();
  });

  it("双击自己发的图片附件后，继续看其他预览时保留这张图", async () => {
    bridge();
    const [turn] = groupMessagesIntoTurns(messages);
    renderScope(<Prompt turn={turn} />);
    await userEvent.dblClick(screen.getByRole("button", { name: /shot\.png/ }));
    const store = spaceRightPanel(SPACE, COORD_TAB);
    expect(store.getValue().temporaryPreviewId).toBeNull();
    act(() => store.getValue().openTab({ id: "b", title: "b", kind: "text", content: "" }));
    expect(previewTabsOf(opened()).map((tab) => tab.title)).toEqual(["shot.png", "b"]);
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
