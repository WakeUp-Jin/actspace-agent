import { expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import type { LocalServiceNotice } from "@actspace/shared/desktop-bridge";
import { LocalServiceBanner } from "../components/LocalServiceBanner";
import { setupBridge } from "./helpers/bridge";

it("keeps the newest notice, retries without a reload and drops the notice once the service returns", async () => {
  let publish!: (value: LocalServiceNotice) => void;
  let resolve!: (value: LocalServiceNotice) => void;
  const late = new Promise<LocalServiceNotice>(done => { resolve = done; });
  const unsubscribe = vi.fn();
  const retry = vi.fn(async () => publish("reconnecting"));
  setupBridge({
    "app.getLocalServiceNotice": () => late, "app.retryLocalService": retry,
    "events.localServiceNoticeChanged": listener => { publish = listener; return unsubscribe; },
  });
  const view = render(<LocalServiceBanner />);
  expect(screen.queryByRole("status")).toBeNull();
  await act(async () => { publish("unavailable"); resolve(null); await late; });
  expect(screen.getByRole("status")).toHaveTextContent("本机服务已断开");
  fireEvent.click(screen.getByRole("button", { name: "重新连接" }));
  expect(retry).toHaveBeenCalledOnce();
  expect(screen.getByRole("status")).toHaveTextContent("正在重新连接本机服务");
  expect(screen.queryByRole("button")).toBeNull();
  act(() => publish(null));
  expect(screen.queryByRole("status")).toBeNull();
  view.unmount();
  expect(unsubscribe).toHaveBeenCalledOnce();
});

it("reads the initial state, waits for the prior writer and keeps the action available after a bridge error", async () => {
  let publish!: (value: LocalServiceNotice) => void;
  setupBridge({
    "app.getLocalServiceNotice": async () => "waiting-for-exit",
    "app.retryLocalService": async () => { throw new Error("internal details"); },
    "events.localServiceNoticeChanged": listener => { publish = listener; return () => {}; },
  });
  render(<LocalServiceBanner />);
  expect(await screen.findByRole("status")).toHaveTextContent("本机服务仍未退出");
  expect(screen.queryByRole("button")).toBeNull();
  act(() => publish("unavailable"));
  fireEvent.click(screen.getByRole("button", { name: "重新连接" }));
  expect(await screen.findByText("重连失败，请重试。")).toBeVisible();
  expect(screen.getByRole("button", { name: "重新连接" })).toBeEnabled();
});

it("never flashes an old reconnecting state after brief interruptions", async () => {
  vi.useFakeTimers();
  try {
    let publish!: (value: LocalServiceNotice) => void;
    setupBridge({
      "events.localServiceNoticeChanged": listener => { publish = listener; return () => {}; },
    });
    render(<LocalServiceBanner />);
    act(() => publish("reconnecting"));
    expect(screen.queryByRole("status")).toBeNull();
    act(() => { publish(null); vi.advanceTimersByTime(1000); });
    expect(screen.queryByRole("status")).toBeNull();
    act(() => { publish("reconnecting"); vi.advanceTimersByTime(1000); });
    expect(screen.getByRole("status")).toHaveTextContent("正在重新连接本机服务");
  } finally { vi.useRealTimers(); }
});
