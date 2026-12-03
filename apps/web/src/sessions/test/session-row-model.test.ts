import type { ApprovalRequest, RuntimeSessionListItem } from "@actspace/shared/runtime-v2";
import { approvalSummary, rowStatus, sessionTitle, workspaceOf } from "../session-row-model";

const item = (id: string, updatedAt: string, archived = false, title: string | null = null) => ({ sessionId: id, updatedAt, metadata: { title, pinned: false, archived } }) as unknown as RuntimeSessionListItem;

it("orders status approval > running > unread > idle", () => {
  expect(rowStatus({ approvals: 1, running: true, unread: true })).toBe("approval");
  expect(rowStatus({ approvals: 0, running: true, unread: true })).toBe("running");
  expect(rowStatus({ approvals: 0, running: false, unread: true })).toBe("unread");
  expect(rowStatus({ approvals: 0, running: false, unread: false })).toBe("idle");
});

it("matches the workspace by root and falls back to the last path segment", () => {
  const list = [{ id: "main", name: "Main", path: "/work/main" }];
  expect(workspaceOf("/work/main/", list)).toEqual({ id: "main", name: "Main" });
  expect(workspaceOf("/other/proj", list).name).toBe("proj");
  expect(workspaceOf(null, list).name).toBe("未知工作区");
});

it("falls back to a default title", () => {
  expect(sessionTitle(item("a", "x"))).toBe("新会话");
  expect(sessionTitle(item("a", "x", false, " 修 bug "))).toBe("修 bug");
});

it("summarizes approvals", () => {
  const base = { toolName: "Bash", resources: [] } as unknown as ApprovalRequest;
  expect(approvalSummary(base)).toBe("Bash");
  expect(approvalSummary({ ...base, resources: [{ kind: "file", access: "write", path: "/a/b/c.ts", targetKind: "file" }] } as unknown as ApprovalRequest)).toBe("修改 b/c.ts");
});
