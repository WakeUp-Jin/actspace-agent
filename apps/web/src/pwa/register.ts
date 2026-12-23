/** 生产构建只在安全上下文注册，包括浏览器信任的本机回环来源（规范 §9）。 */
export function canRegisterServiceWorker(): boolean {
  return typeof window !== "undefined" && window.isSecureContext && "serviceWorker" in navigator && import.meta.env.PROD;
}

export function registerServiceWorker(onUpdate: (activate: () => void) => void): void {
  if (!canRegisterServiceWorker()) return;
  const container = navigator.serviceWorker;
  let controlled = !!container.controller;
  let reloaded = false;
  container.addEventListener("controllerchange", () => {
    // 首次安装时 clients.claim() 也会触发事件，重载会清空刚输入的连接码。
    if (!controlled) { controlled = true; return; }
    if (reloaded) return;
    reloaded = true;
    window.location.reload();
  });
  const offer = (worker: ServiceWorker) => onUpdate(() => worker.postMessage({ type: "skip-waiting" }));

  void container.register("/sw.js", { scope: "/" }).then(registration => {
    if (registration.waiting && container.controller) offer(registration.waiting);
    registration.addEventListener("updatefound", () => {
      const worker = registration.installing;
      worker?.addEventListener("statechange", () => {
        // 有 controller 才说明是更新而不是首次安装
        if (worker.state === "installed" && container.controller) offer(worker);
      });
    });
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") void registration.update().catch(() => undefined);
    });
  }).catch(() => undefined);
}
