import type { RuntimeSessionListItem } from "@actspace/shared/runtime-v2";
import type { HostView } from "../../../connection/hosts-store";
import { buildListRows, formatListTime, summarize } from "../list-model";
import { commandApproval } from "../../approvals/test/fixtures";

const now = new Date("2026-12-03T12:00:00");
const item = (sessionId: string, updatedAt: string, title = sessionId): RuntimeSessionListItem => ({ sessionId, updatedAt, workspaceRoot: "/work/main", metadata: { title, pinned: false, archived: false } }) as unknown as RuntimeSessionListItem;
const host = (overrides: Partial<HostView> = {}): HostView => ({ hostId: "a", name: "办公室", address: "a:4317", url: "ws://a:4317/rpc", deviceName: "x", pairedAt: "", status: "ready", maintenance: false, retryAt: null, lastConnectedAt: null, error: null, description: { workspaces: [{ id: "main", name: "Main", path: "/work/main" }] } as never, role: "agent", running: new Set(), approvals: new Map(), ...overrides });

it("formats the list time", () => {
  expect(formatListTime("2026-12-03T11:59:40", now)).toBe("刚刚");
  expect(formatListTime("2026-12-03T11:40:00", now)).toBe("20 分钟前");
  expect(formatListTime("2026-12-03T08:05:00", now)).toBe("08:05");
  expect(formatListTime("2026-12-02T20:00:00", now)).toBe("昨天");
  expect(formatListTime("2026-11-20T20:00:00", now)).toBe("11/20");
});

it("puts approvals first, then newest first, with the right status and snippet", () => {
  const rows = buildListRows({
    sessions: [item("old", "2026-12-01T00:00:00"), item("new", "2026-12-03T10:00:00"), item("wait", "2026-11-30T00:00:00", "重启 nginx"), item("run", "2026-12-02T00:00:00")],
    host: host({ running: new Set(["run"]), approvals: new Map([["wait", [commandApproval({ sessionId: "wait" })]]]) }),
    seen: { [JSON.stringify(["a", "old"])]: "2026-12-01T00:00:00", [JSON.stringify(["a", "new"])]: "2026-12-03T09:00:00", [JSON.stringify(["a", "run"])]: "2026-12-02T00:00:00", [JSON.stringify(["a", "wait"])]: "2026-11-30T00:00:00" },
    now,
  });
  expect(rows.map(row => `${row.item.sessionId}:${row.status}`)).toEqual(["wait:approval", "new:unread", "run:running", "old:idle"]);
  expect(rows[0].snippet).not.toBe("Main");
  expect(rows[1].snippet).toBe("Main");
  expect(summarize(rows)).toEqual({ waiting: 1, running: 1, done: 1 });
});

it("does not mark the open session as unread", () => {
  const rows = buildListRows({ sessions: [item("s", "2026-12-03T10:00:00")], host: host(), seen: { [JSON.stringify(["a", "s"])]: "2026-12-03T09:00:00" }, openSessionId: "s", now });
  expect(rows[0].status).toBe("idle");
});
