import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { AddServerPanel } from "../components/settings/hosts/AddServerPanel";
import { setupBridge } from "./helpers/bridge";

afterEach(() => { cleanup(); vi.useRealTimers(); });
const CODE = "actspace://127.0.0.1:4317/K7QD-M2XP";
const onAdded = vi.fn(async () => undefined);
function panel() { return render(<AddServerPanel onAdded={onAdded} viewOf={() => undefined} listError={null} />); }

it("Windows 配对进度、慢提示与超时都使用本机凭据文案并保留连接码状态", async () => {
  const platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("Win32");
  try {
    vi.useFakeTimers();
    let requestId = "";
    const bridge = setupBridge({ "hosts.addByCode": input => { requestId = input.requestId!; return new Promise(() => {}); } });
    panel();
    fireEvent.change(screen.getByLabelText("连接码"), { target: { value: CODE } });
    fireEvent.click(screen.getByRole("button", { name: "连接" }));
    act(() => bridge.emit("hostPairingProgress", { requestId, stage: "credentials", state: "running", elapsedMs: [400, 600, 0, 0] }));
    expect(screen.getByLabelText("保存本机凭据：进行中")).toBeInTheDocument();
    await act(() => vi.advanceTimersByTimeAsync(8_000));
    expect(screen.getByText(/正在保存本机凭据/)).toBeInTheDocument();
    expect(document.body).not.toHaveTextContent(/钥匙串|密钥环|macOS/);
    act(() => bridge.emit("hostPairingProgress", { requestId, stage: "credentials", state: "failed", elapsedMs: [400, 600, 59000, 0],
      error: "连接已超过 60 秒，系统钥匙串一直没有回应，请检查是否有未处理的钥匙串授权窗口。这个连接码已经用掉了，请在服务器上重新生成。" }));
    expect(screen.getByRole("alert")).toHaveTextContent(/60 秒.*本机凭据.*连接码已经用掉/);
    expect(screen.getByRole("alert")).not.toHaveTextContent(/钥匙串|密钥环|macOS/);
  } finally { platform.mockRestore(); }
});

it("shows stages, elapsed time and delayed system authorization help", async () => {
  vi.useFakeTimers();
  let requestId = "";
  const start = vi.fn((input: { requestId?: string }) => { requestId = input.requestId!; return new Promise(() => {}); });
  const cancel = vi.fn(async () => undefined);
  const bridge = setupBridge({ "hosts.addByCode": start, "hosts.cancelPairing": cancel });
  panel();
  fireEvent.change(screen.getByLabelText("连接码"), { target: { value: CODE } });
  fireEvent.submit(screen.getByRole("button", { name: "连接" }).closest("form")!);
  expect(screen.getByText("连上服务器")).toBeInTheDocument();
  act(() => bridge.emit("hostPairingProgress", { requestId, stage: "credentials", state: "running", elapsedMs: [400, 600, 0, 0] }));
  expect(screen.queryByText(/在等系统授权/)).not.toBeInTheDocument();
  await act(() => vi.advanceTimersByTimeAsync(8_000));
  expect(screen.getByText(/在等系统授权/)).toHaveTextContent(/点「允许」后会自动继续/);
  expect(screen.getByText("8s")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "取消" }));
  await act(async () => {});
  expect(cancel).toHaveBeenCalledWith({ requestId });
  expect(screen.queryByRole("button", { name: "取消" })).not.toBeInTheDocument();
});

it("keeps input for retry and ignores late progress/results from a cancelled attempt", async () => {
  let resolve!: (value: unknown) => void; let requestId = "";
  const start = vi.fn((input: { requestId?: string }) => { requestId = input.requestId!; return new Promise(r => { resolve = r; }); });
  const bridge = setupBridge({ "hosts.addByCode": start, "hosts.cancelPairing": async () => undefined });
  panel(); fireEvent.change(screen.getByLabelText("连接码"), { target: { value: CODE } });
  fireEvent.click(screen.getByRole("button", { name: "连接" }));
  const oldId = requestId;
  fireEvent.click(screen.getByRole("button", { name: "取消" })); await act(async () => {});
  await act(async () => { resolve({ id: "late", name: "late" }); });
  expect(screen.queryByText(/已连接 late/)).not.toBeInTheDocument();
  expect(screen.getByLabelText("连接码")).toHaveValue(CODE);
  fireEvent.click(screen.getByRole("button", { name: "重试" }));
  act(() => bridge.emit("hostPairingProgress", { requestId: oldId, stage: "verify", state: "completed", elapsedMs: [1, 1, 1, 1] }));
  expect(screen.getByRole("button", { name: "取消" })).toBeEnabled();
  act(() => bridge.emit("hostPairingProgress", { requestId, stage: "credentials", state: "failed", elapsedMs: [400, 600, 59000, 0], error: "连接已超过 60 秒，系统钥匙串一直没有回应。这个连接码已经用掉了，请在服务器上重新生成。" }));
  expect(screen.getByRole("alert")).toHaveTextContent(/60 秒.*连接码已经用掉/);
  expect(screen.getByRole("button", { name: "重试" })).toBeEnabled();
});

it("cancels when leaving the panel and drops subsequent results", async () => {
  const cancel = vi.fn(async () => undefined); const added = vi.fn(async () => undefined);
  setupBridge({ "hosts.addByCode": () => new Promise(() => {}), "hosts.cancelPairing": cancel });
  const view = render(<AddServerPanel onAdded={added} viewOf={() => undefined} listError={null} />);
  fireEvent.change(screen.getByLabelText("连接码"), { target: { value: CODE } });
  fireEvent.click(screen.getByRole("button", { name: "连接" })); view.unmount();
  expect(cancel).toHaveBeenCalledWith({ requestId: expect.any(String) }); expect(added).not.toHaveBeenCalled();
});
it("accepts completion events before the IPC result and shows the connected result", async () => {
  let resolve!: (value: unknown) => void; let requestId = "";
  const bridge = setupBridge({ "hosts.addByCode": input => { requestId = input.requestId!; return new Promise(r => { resolve = r; }); } });
  panel(); fireEvent.change(screen.getByLabelText("连接码"), { target: { value: CODE } });
  fireEvent.click(screen.getByRole("button", { name: "连接" }));
  act(() => bridge.emit("hostPairingProgress", { requestId, stage: "verify", state: "completed", elapsedMs: [400, 600, 100, 100] }));
  await act(async () => { resolve({ id: "connected", hostId: "connected", name: "Cloud" }); });
  expect(screen.getByText("已连接")).toBeInTheDocument();
  expect(screen.getByText("Cloud")).toBeInTheDocument();
});
it.each([
  ["connect", /还在等服务器回应/],
  ["authenticate", /还在等服务器完成配对/],
  ["verify", /还在验证服务器并保存本机连接/],
] as const)("explains a slow %s stage after eight seconds", async (stage, hint) => {
  vi.useFakeTimers(); let requestId = "";
  const bridge = setupBridge({ "hosts.addByCode": input => { requestId = input.requestId!; return new Promise(() => {}); } });
  panel(); fireEvent.change(screen.getByLabelText("连接码"), { target: { value: CODE } });
  fireEvent.click(screen.getByRole("button", { name: "连接" }));
  act(() => bridge.emit("hostPairingProgress", { requestId, stage, state: "running", elapsedMs: [0, 0, 0, 0] }));
  await act(() => vi.advanceTimersByTimeAsync(7_000)); expect(screen.queryByText(hint)).not.toBeInTheDocument();
  await act(() => vi.advanceTimersByTimeAsync(1_000)); expect(screen.getByText(hint)).toBeInTheDocument();
});
