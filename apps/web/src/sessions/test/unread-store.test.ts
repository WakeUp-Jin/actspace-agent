import { isUnread, markSeen, resetUnreadCache, seedSeen } from "../unread-store";

beforeEach(() => resetUnreadCache());

it("treats sessions never seen as read", () => {
  expect(isUnread("h1", "a", "2026-01-02", null)).toBe(false);
});
it("becomes unread when updatedAt moves past the seen value", () => {
  markSeen("h1", "a", "2026-01-01");
  expect(isUnread("h1", "a", "2026-01-01", null)).toBe(false);
  expect(isUnread("h1", "a", "2026-01-02", null)).toBe(true);
});
it("never flags the open session and never moves backwards", () => {
  markSeen("h1", "a", "2026-01-05");
  markSeen("h1", "a", "2026-01-01");
  expect(JSON.parse(localStorage.getItem("actspace.web.seen")!)).toEqual({ [JSON.stringify(["h1", "a"])]: "2026-01-05" });
  expect(isUnread("h1", "a", "2026-01-09", "a")).toBe(false);
});
it("persists to localStorage", () => {
  markSeen("h1", "b", "2026-02-01");
  resetUnreadCache();
  expect(isUnread("h1", "b", "2026-02-02", null)).toBe(true);
});
it("seeds a baseline only for sessions without a record", () => {
  markSeen("h1", "a", "2026-01-05");
  seedSeen("h1", [{ sessionId: "a", updatedAt: "2026-01-09" }, { sessionId: "c", updatedAt: "2026-01-03" }]);
  expect(isUnread("h1", "a", "2026-01-09", null)).toBe(true);
  expect(isUnread("h1", "c", "2026-01-03", null)).toBe(false);
  expect(isUnread("h1", "c", "2026-01-04", null)).toBe(true);
});
it("isolates identical session IDs on different servers", () => {
  markSeen("a", "same", "2026-01-01");
  markSeen("b", "same", "2026-01-03");
  expect(isUnread("a", "same", "2026-01-02", null)).toBe(true);
  expect(isUnread("b", "same", "2026-01-02", null)).toBe(false);
});
