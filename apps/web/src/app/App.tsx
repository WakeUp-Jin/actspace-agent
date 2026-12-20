import { useEffect } from "react";
import { HostsContext, useHosts, useHostsStore } from "../connection/use-hosts";
import type { HostsStore } from "../connection/hosts-store";
import { ApprovalSheetHost } from "../pages/approvals/ApprovalSheetHost";
import { ConnectPage } from "../pages/connect/ConnectPage";
import { SessionDetail } from "../pages/session/SessionDetail";
import { SessionListPane } from "../pages/sessions/SessionListPane";
import { ServerPage } from "../pages/settings/ServerPage";
import { SettingsPage } from "../pages/settings/SettingsPage";
import { UpdateToast } from "../pwa/UpdateToast";
import { ErrorBoundary } from "../ui/ErrorBoundary";
import { ToastProvider } from "../ui/Toast";
import { AppCrashScreen } from "./AppCrashScreen";
import { EmptyDetail, Layout } from "./Layout";
import { navigate, useRoute } from "./router";
import { applyTheme, readTheme } from "./theme";
import { useWide } from "./use-wide";

function Shell() {
  const store = useHostsStore();
  const { hosts, activeHostId } = useHosts();
  const route = useRoute();
  const wide = useWide();
  useEffect(() => { store.start(); }, [store]);

  const sessionHostId = route.name === "session" ? route.hostId : null;
  const known = sessionHostId === null || hosts.some(host => host.hostId === sessionHostId);
  // 打开别的服务器上的会话：先把那台设成当前；不存在的服务器回到列表。
  useEffect(() => {
    if (sessionHostId === null) return;
    if (!known) navigate({ name: "home" }, { replace: true });
    else if (sessionHostId !== activeHostId) store.setActive(sessionHostId);
  }, [sessionHostId, known, activeHostId, store]);

  // 一台服务器都没有时只显示连接页。
  if (hosts.length === 0) return <div className="mx-auto h-dvh w-full max-w-[720px]"><ConnectPage /></div>;
  if (route.name === "session" && (!known || sessionHostId !== activeHostId)) return null;

  const selected = route.name === "session" ? route.sessionId : null;
  const page = route.name === "session" ? <SessionDetail key={`${route.hostId}/${route.sessionId}`} hostId={route.hostId} sessionId={route.sessionId} />
    : route.name === "settings" ? <SettingsPage />
    : route.name === "server" ? <ServerPage key={route.hostId} hostId={route.hostId} />
    : route.name === "connect" ? <ConnectPage />
    : null;
  return (
    <>
      <Layout wide={wide} list={<SessionListPane selectedSessionId={selected} />} detail={wide ? page ?? <EmptyDetail /> : page} />
      <ApprovalSheetHost />
    </>
  );
}

function renderCrash(error: Error) {
  return (
    <AppCrashScreen
      error={error}
      onReload={() => window.location.reload()}
      onHome={window.location.pathname === "/" ? undefined : () => window.location.assign("/")}
    />
  );
}

/** store 由入口创建并活过整个页面：StrictMode 开发期会卸载再挂载一次，不能在卸载时 dispose。 */
export function App({ store }: { readonly store: HostsStore }) {
  useEffect(() => { applyTheme(readTheme()); }, []);
  return (
    <ErrorBoundary fallback={renderCrash}>
      <HostsContext.Provider value={store}>
        <ToastProvider>
          <Shell />
          <UpdateToast />
        </ToastProvider>
      </HostsContext.Provider>
    </ErrorBoundary>
  );
}
