import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ComputerUseToolPreview } from "@actspace/shared";
import type { ComputerUseBlock } from "../components/messages/ComputerUseLine";
import { ToolLogLine } from "../components/messages/ToolLogLine";
import { setupBridge } from "./helpers/bridge";
import { TestWorkbenchProviders } from "./helpers/workbench";

const frame = {
  frameId: "F1", artifactId: "archive-1", width: 640, height: 360,
  capturedAt: "2026-12-01T00:00:00.000Z", historical: true,
};
function line(computerUse: ComputerUseToolPreview, status: ComputerUseBlock["status"] = "completed") {
  const message: ComputerUseBlock = {
    id: "call", createdAt: frame.capturedAt, kind: "tool", toolName: "computer_use",
    title: "private title", content: "private content", status, computerUse,
  };
  return <TestWorkbenchProviders activeSession={{ sessionId: "s1" }}><ToolLogLine message={message} /></TestWorkbenchProviders>;
}

afterEach(cleanup);

describe("操控电脑 · 工具行", () => {
  it("distinguishes same-second screenshots and keeps the original UUID in keyboard-accessible details", async () => {
    const user = userEvent.setup();
    const read = vi.fn(async () => ({ dataUrl: "data:image/png;base64,AAAA" }));
    setupBridge({ "sessions.readArtifact": read });
    const first = {
      ...frame, frameId: "4391f098-6d93-4b83-9463-2f493659a1c6",
      capturedAt: new Date(2026, 11, 20, 22, 2, 46).toISOString(), historical: false,
    };
    const second = { ...first, frameId: "e1c81357-abbe-4473-aefa-09848817af24", artifactId: "archive-2" };
    render(<>
      {line({ action: "screenshot", delivery: "not_sent", frame: first })}
      {line({ action: "click", delivery: "sent", frame: second })}
      {line({ action: "recall_frame", delivery: "not_sent", frame: { ...first, historical: true } })}
    </>);
    const buttons = await screen.findAllByRole("button", { name: /^查看截图 / });
    expect(buttons.map(button => button.textContent)).toEqual([
      "查看截图 · 22:02:46 #59a1c6", "查看截图 · 22:02:46 #17af24", "查看截图 · 22:02:46 #59a1c6（历史）",
    ]);
    expect(document.body.textContent).not.toContain(first.frameId);
    expect(read).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "查看截图 · 22:02:46 #17af24" }));
    const title = "历史截图 · 22:02:46 #17af24";
    expect(await screen.findByRole("img", { name: title })).toHaveAttribute("src", "data:image/png;base64,AAAA");
    expect(read).toHaveBeenCalledWith({ sessionId: "s1", artifactPath: second.artifactId });
    const dialog = screen.getByRole("dialog", { name: title });
    expect(dialog.querySelector("time")).toHaveAttribute("datetime", second.capturedAt);
    expect(dialog).toHaveTextContent("640 × 360");
    expect(screen.getByText(second.frameId)).not.toBeVisible();
    const summary = screen.getByText("截图编号");
    summary.focus();
    expect(summary).toHaveFocus();
    await user.click(summary);
    expect(screen.getByText(second.frameId)).toBeVisible();
    expect(read).toHaveBeenCalledOnce();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(buttons[1]).toHaveFocus());
  });

  it("only loads the requested historical artifact on demand, without selecting or capturing", async () => {
    const read = vi.fn(async () => ({ dataUrl: "data:image/png;base64,AAAA" }));
    const select = vi.fn();
    const getState = vi.fn();
    setupBridge({ "sessions.readArtifact": read, "computerUse.select": select, "computerUse.getState": getState });
    const user = userEvent.setup();
    render(line({ action: "recall_frame", delivery: "not_sent", frame }));
    const trigger = await screen.findByRole("button", { name: "查看截图 F1" });
    expect(read).not.toHaveBeenCalled();
    trigger.focus();
    await user.keyboard("{Enter}");
    expect(await screen.findByRole("img", { name: "历史截图 F1" })).toHaveAttribute("src", "data:image/png;base64,AAAA");
    expect(read).toHaveBeenCalledWith({ sessionId: "s1", artifactPath: "archive-1" });
    expect(screen.getByRole("dialog")).toHaveTextContent("640 × 360");
    await user.keyboard("{Escape}");
    await waitFor(() => expect(trigger).toHaveFocus());
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(getState).not.toHaveBeenCalled();
    expect(select).not.toHaveBeenCalled();
  });

  it.each(["missing", "invalid", "rejected"])("handles %s screenshots without showing a substitute", async failure => {
    const user = userEvent.setup();
    const read = vi.fn(async () => {
      if (failure === "rejected") throw new Error("private path");
      return failure === "missing" ? { error: "not_found" } : { dataUrl: "file:///private/path" };
    });
    setupBridge({ "sessions.readArtifact": read });
    render(line({ action: "screenshot", delivery: "not_sent", frame }));
    await user.click(await screen.findByRole("button", { name: "查看截图 F1" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("截图已清理或无法读取");
    expect(screen.queryByRole("img")).not.toBeInTheDocument();
    expect(document.body.textContent).not.toContain("private");
    expect(read).toHaveBeenCalledOnce();
  });

  it.each(["target_in_use", "background_unavailable", "occluded", "focus_lost"] as const)(
    "explains a paused %s action without requesting a foreground handoff", async code => {
      render(line({ action: "click", delivery: "not_sent", code }, "failed"));
      expect(await screen.findByText(/已暂停/)).toBeVisible();
      expect(document.body.textContent).not.toMatch(/切回|置前|15 秒|private/);
    },
  );

  it("distinguishes hidden feedback from a pause requiring manual resume", async () => {
    render(line({ action: "click", delivery: "not_sent", code: "feedback_unavailable" }, "failed"));
    expect(await screen.findByText(/遮挡/)).toBeVisible();
    expect(document.body.textContent).not.toMatch(/已暂停|继续|授权|置前|恢复/);
  });

  it("explains missing click evidence without implying a pause or another authorization", async () => {
    render(line({ action: "type", delivery: "not_sent", code: "input_focus_required" }, "failed"));
    expect(await screen.findByText(/未发送按键/)).toBeVisible();
    expect(document.body.textContent).not.toMatch(/已暂停|重新授权|辅助功能/);
  });

  it("distinguishes observation, input, pause, sent and unknown outcomes without raw content", async () => {
    const { rerender } = render(line({ action: "screenshot", delivery: "not_sent" }, "running"));
    expect((await screen.findAllByText("观察窗口")).length).toBeGreaterThan(0);
    rerender(line({ action: "type", delivery: "not_sent", code: "focus_lost" }, "failed"));
    expect(screen.getByText("输入文字")).toBeVisible();
    expect(screen.getByText(/已暂停/)).toBeVisible();
    rerender(line({ action: "drag", delivery: "sent", code: "capture_failed" }, "failed"));
    expect(screen.getByText(/已发送，未能确认结果/)).toBeVisible();
    rerender(line({ action: "key", delivery: "unknown", code: "input_failed" }, "failed"));
    expect(screen.getByText("投递结果未知，请先核对窗口")).toBeVisible();
    rerender(line({ action: "key", delivery: "not_sent", code: "cancelled" }, "failed"));
    expect(screen.getByText("已取消")).toBeVisible();
    rerender(line({ action: "type", delivery: "not_sent" }, "outcome-unknown"));
    expect(screen.getByText(/投递结果未知/)).toBeVisible();
    rerender(line({ action: "type", delivery: "not_sent" }, "aborted"));
    expect(screen.getByText(/已取消/)).toBeVisible();
    rerender(line({ action: "click", delivery: "not_sent", code: "out_of_bounds" }, "failed"));
    expect(screen.getByText(/失败.*超出窗口/)).toBeVisible();
    expect(document.body.textContent).not.toContain("private");
  });
});
