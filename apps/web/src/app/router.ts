import { useSyncExternalStore } from "react";

// History API 路由：/、/h/:hostId/sessions/:sessionId、/connect、/settings、/settings/servers/:hostId。未知路径回到 /。
export type Route =
  | { readonly name: "home" }
  | { readonly name: "session"; readonly hostId: string; readonly sessionId: string }
  | { readonly name: "connect" }
  | { readonly name: "settings" }
  | { readonly name: "server"; readonly hostId: string };

const decode = (value: string): string | null => { try { return decodeURIComponent(value); } catch { return null; } };

export function parseRoute(pathname: string): Route {
  const path = pathname.replace(/\/+$/, "") || "/";
  if (path === "/connect") return { name: "connect" };
  if (path === "/settings") return { name: "settings" };
  const session = /^\/h\/([^/]+)\/sessions\/([^/]+)$/.exec(path);
  if (session) {
    const hostId = decode(session[1]), sessionId = decode(session[2]);
    return hostId !== null && sessionId !== null ? { name: "session", hostId, sessionId } : { name: "home" };
  }
  const server = /^\/settings\/servers\/([^/]+)$/.exec(path);
  if (server) {
    const hostId = decode(server[1]);
    return hostId !== null ? { name: "server", hostId } : { name: "settings" };
  }
  return { name: "home" };
}

export function formatRoute(route: Route): string {
  switch (route.name) {
    case "home": return "/";
    case "connect": return "/connect";
    case "settings": return "/settings";
    case "session": return `/h/${encodeURIComponent(route.hostId)}/sessions/${encodeURIComponent(route.sessionId)}`;
    case "server": return `/settings/servers/${encodeURIComponent(route.hostId)}`;
  }
}

const CHANGE = "actspace:navigate";
let current: Route = typeof location === "undefined" ? { name: "home" } : parseRoute(location.pathname);
let currentPath = typeof location === "undefined" ? "/" : location.pathname;

function read(): Route {
  if (location.pathname !== currentPath) {
    currentPath = location.pathname;
    current = parseRoute(currentPath);
  }
  return current;
}

export function navigate(route: Route, options: { replace?: boolean } = {}): void {
  const path = formatRoute(route);
  if (path === location.pathname) return;
  // 带 app 标记的历史项才能用 history.back() 返回；深链打开时没有。
  if (options.replace) {
    const state = history.state as { app?: boolean; from?: string } | null;
    history.replaceState(state, "", path);
    // 删除服务器后回到原来的设置页，避免栈顶有两个相同地址，返回一次仍停在原地。
    if (state?.app && state.from === path) history.back();
  } else history.pushState({ app: true, from: location.pathname }, "", path);
  window.dispatchEvent(new Event(CHANGE));
}

/** 返回上一页；直接打开的深链没有历史时回到首页。 */
export function goBack(): void {
  if ((history.state as { app?: boolean } | null)?.app) history.back();
  else navigate({ name: "home" }, { replace: true });
}

function subscribe(listener: () => void): () => void {
  window.addEventListener("popstate", listener);
  window.addEventListener(CHANGE, listener);
  return () => { window.removeEventListener("popstate", listener); window.removeEventListener(CHANGE, listener); };
}

export function useRoute(): Route {
  return useSyncExternalStore(subscribe, read, read);
}
