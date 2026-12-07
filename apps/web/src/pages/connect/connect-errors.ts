// 配对失败和凭证失效的文案（front-web-pwa客户端规范 §5「出错」）。HostsStore.pair 抛出的已经是给人看的中文，这里只决定挂在哪个输入框下面。
export type ConnectField = "connection-code" | "address" | "code" | "form";
export type ConnectMessage = { readonly field: ConnectField; readonly message: string };

export const REVOKED_MESSAGE = "这台设备已在服务器上被移除，重新配对后才能用";
export const UNAUTHENTICATED_MESSAGE = "登录已失效，请重新配对";

export function revokedMessage(status: "revoked" | "unauthenticated" | string | null): string | null {
  return status === "revoked" ? REVOKED_MESSAGE : status === "unauthenticated" ? UNAUTHENTICATED_MESSAGE : null;
}

export function describeConnectError(error: unknown, mode: "code" | "manual"): ConnectMessage {
  const message = error instanceof Error && error.message ? error.message : "连接失败，请稍后再试";
  if (message.startsWith("这不是连接码") || message.startsWith("手机端不能用 SSH")) return { field: "connection-code", message };
  if (message.startsWith("配对码无效")) return { field: mode === "manual" ? "code" : "connection-code", message };
  if (message.startsWith("连不上")) return { field: mode === "manual" ? "address" : "connection-code", message };
  if (message.startsWith("地址")) return { field: "address", message };
  return { field: "form", message };
}
