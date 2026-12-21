// @vitest-environment jsdom
import type { ComputerUseState } from "@actspace/shared";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useComputerUse } from "../components/composer/use-computer-use";
import { setupBridge } from "./helpers/bridge";

const idle = { status: "idle" } as const;
const background = { status: "waiting", mode: "background", title: "Notes" } as const;
const foreground = { ...background, mode: "foreground" } as const;
const advance = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

describe("computer use grant mode", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { cleanup(); vi.useRealTimers(); });

  it.each(["select", "getState", "pause", "resume"] as const)(
    "rejects a conflicting %s until revocation, then allows a new explicit foreground grant", async fault => {
      const read = vi.fn<() => Promise<ComputerUseState>>().mockResolvedValueOnce(idle).mockResolvedValue(background);
      const stop = vi.fn(async () => idle);
      setupBridge({
        "computerUse.getState": read,
        "computerUse.select": async ({ mode }) => fault === "select" || mode === "foreground" ? foreground : background,
        "computerUse.pause": async () => ({ ...(fault === "pause" ? foreground : background), status: "paused", reason: "paused" }),
        "computerUse.resume": async () => foreground,
        "computerUse.stop": stop,
      }, "computer-use");
      const { result } = renderHook(() => useComputerUse(true, "s1"));
      await advance();
      await act(() => result.current.command("select", "s1", "background"));
      if (fault === "getState") {
        read.mockResolvedValueOnce(foreground);
        await advance(1000);
      }
      if (fault === "pause" || fault === "resume") await act(() => result.current.command("pause"));
      if (fault === "resume") await act(() => result.current.command("resume"));
      expect(result.current.view?.uncertain).toBe(true);
      await advance(1000);
      expect(result.current.view?.uncertain).toBe(true);
      expect(result.current.canSelect).toBe(false);

      await act(() => result.current.command("stop"));
      expect(stop).toHaveBeenCalledExactlyOnceWith({ sessionId: "s1" });
      expect(result.current.canSelect).toBe(true);
      await act(() => result.current.command("select", "s1", "foreground"));
      expect(result.current.view?.state).toEqual(foreground);
      expect(result.current.view?.uncertain).toBeFalsy();
    },
  );

  it("binds a restored foreground grant across another session's unsuccessful selection", async () => {
    const busy = { status: "busy", reason: "busy" } as const;
    const read = vi.fn<() => Promise<ComputerUseState>>()
      .mockResolvedValueOnce(foreground).mockResolvedValueOnce(busy).mockResolvedValueOnce(background);
    setupBridge({ "computerUse.getState": read, "computerUse.select": async () => busy }, "computer-use");
    const { result, rerender } = renderHook(id => useComputerUse(true, id), { initialProps: "s1" });
    await advance();
    expect(result.current.view?.state).toEqual(foreground);
    rerender("s2");
    await advance();
    expect(result.current.canSelect).toBe(true);
    await act(() => result.current.command("select", "s2", "background"));
    expect(result.current.view?.state).toEqual(busy);
    rerender("s1");
    await advance();
    expect(result.current.view?.uncertain).toBe(true);
  });
});
