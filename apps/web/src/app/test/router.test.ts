import { formatRoute, parseRoute, type Route } from "../router";

it("round-trips every route", () => {
  const routes: Route[] = [{ name: "home" }, { name: "connect" }, { name: "settings" }, { name: "server", hostId: "h 1/é" }, { name: "session", hostId: "host-1", sessionId: "s 1/é" }];
  for (const route of routes) expect(parseRoute(formatRoute(route))).toEqual(route);
});

it("puts the host id into session and server addresses", () => {
  expect(formatRoute({ name: "session", hostId: "a", sessionId: "b" })).toBe("/h/a/sessions/b");
  expect(formatRoute({ name: "server", hostId: "a" })).toBe("/settings/servers/a");
});

it("falls back to home for unknown or malformed paths", () => {
  expect(parseRoute("/nope")).toEqual({ name: "home" });
  expect(parseRoute("/sessions/a")).toEqual({ name: "home" });
  expect(parseRoute("/h/a/sessions/a/b")).toEqual({ name: "home" });
  expect(parseRoute("/h/a/sessions/%E0%A4%A")).toEqual({ name: "home" });
  expect(parseRoute("/settings/")).toEqual({ name: "settings" });
  expect(parseRoute("/settings/servers/%E0%A4%A")).toEqual({ name: "settings" });
});
