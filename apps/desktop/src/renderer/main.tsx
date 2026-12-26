import React from "react";
import ReactDOM from "react-dom/client";
import { App } from "./App";
import { applyAppearance } from "./appearance/apply";
import { loadAppearance } from "./appearance/storage";
import { appApi } from "./api/app";
import { hasPreloadBridge } from "./api/bridge";
import { ensureBridge, renderBridgeMissing } from "./bridge-bootstrap";
import { AppCrashScreen } from "./components/AppCrashScreen";
import { ErrorBoundary } from "./components/ui/ErrorBoundary";
import { LiveAnnouncerProvider } from "./components/ui/LiveAnnouncer";
import { TooltipProvider } from "./components/ui/Tooltip";
import { remoteSessionPrefs } from "./target/remote-session-prefs";
import { migrateLegacyRemoteModels, newSessionModels } from "./target/use-model-catalog";
import { startJankRecord } from "./jank-record";
import { reportUncaughtErrors } from "./uncaught-errors";
import "./styles/index.css";

reportUncaughtErrors();
startJankRecord();

if (hasPreloadBridge()) {
  document.documentElement.classList.add("is-electron");
}

// Windows 和 Linux 的系统按钮在网页外。预览时沿用客户端平台的布局。
if (navigator.platform.startsWith("Mac")) document.documentElement.classList.add("mac-window-controls");

const root = document.getElementById("root")!;

// bridge 先就位：外观重放会调 `appearance.setNativeTheme`，App 首帧就会读会话。
void ensureBridge().then(async (source) => {
  if (source === "missing") {
    renderBridgeMissing(root);
    return;
  }
  // 渲染前重放外观偏好（主题 data-theme + 字体 + 代码字号），避免先默认再跳变的闪烁（FOUC）。
  applyAppearance(loadAppearance());
  // Keep the startup message visible until the first connection attempt ends.
  // On failure the existing recovery UI must still be able to mount.
  const bootstrapState = await appApi.getBootstrapState().catch((error: unknown) => {
    console.error("Failed to load bootstrap state", error);
    return null;
  });
  // 15 T8：旧的远端模型记录迁到新结构，只做一次（迁移后删除旧 key）。
  migrateLegacyRemoteModels(window.localStorage, remoteSessionPrefs, newSessionModels);
  ReactDOM.createRoot(root).render(
    <React.StrictMode>
      <ErrorBoundary area="app" fallback={({ error }) => <AppCrashScreen error={error} onReload={() => window.location.reload()} />}>
        <TooltipProvider delayDuration={350} skipDelayDuration={120}>
          <LiveAnnouncerProvider>
            <App bootstrapState={bootstrapState} />
          </LiveAnnouncerProvider>
        </TooltipProvider>
      </ErrorBoundary>
    </React.StrictMode>
  );
}).catch((error: unknown) => {
  // 开发模式下 mock 动态 import 失败时不留白屏。
  console.error(error);
  renderBridgeMissing(root);
});
