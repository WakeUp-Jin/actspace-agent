import type { HostView } from "../../../connection/hosts-store";
import { hostDotTone, hostState, otherHostsWaiting, waitingCount } from "../host-status";

const host = (overrides: Partial<HostView> = {}): HostView => ({ hostId: "a", name: "办公室", address: "a:4317", url: "", deviceName: "", pairedAt: "", status: "ready", maintenance: false, retryAt: null, lastConnectedAt: null, error: null, description: null, role: "agent", running: new Set(), approvals: new Map(), ...overrides });
const now = new Date("2026-12-03T12:00:00");

it("picks one state in priority order", () => {
  expect(hostState(host({ status: "revoked" }), 3, now)).toEqual({ text: "已被移除", tone: "bad", dim: true });
  expect(hostState(host({ status: "unauthenticated" }), 0, now).text).toBe("已被移除");
  expect(hostState(host(), 2, now)).toEqual({ text: "2 个等你", tone: "approval", dim: false });
  expect(hostState(host({ running: new Set(["s1", "s2", "s3"]) }), 0, now).text).toBe("已连接 · 3 个运行中");
  expect(hostState(host(), 0, now).text).toBe("已连接");
  expect(hostState(host({ role: "hand" }), 0, now).text).toBe("没配模型");
  expect(hostState(host({ status: "reconnecting" }), 0, now).text).toBe("重连中");
  expect(hostState(host({ status: "connecting" }), 0, now).text).toBe("连接中");
  expect(hostState(host({ status: "failed", lastConnectedAt: "2026-12-03T08:05:00" }), 0, now)).toEqual({ text: "连不上 · 08:05", tone: "bad", dim: true });
});

it("colours the status dot and counts waiting servers", () => {
  expect(hostDotTone(host())).toBe("ok");
  expect(hostDotTone(host({ status: "failed" }))).toBe("bad");
  expect(hostDotTone(host({ status: "reconnecting" }))).toBeUndefined();
  const pending = [{ hostId: "a" }, { hostId: "a" }, { hostId: "b" }];
  expect(waitingCount(pending, "a")).toBe(2);
  expect(otherHostsWaiting(pending, "a")).toBe(1);
});
