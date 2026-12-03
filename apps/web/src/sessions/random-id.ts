/**
 * 生成 UUID v4，用作 `tasks.submit` 的 submissionId。
 * 网页用 http 打开（规范 3.1），不是安全上下文，浏览器不提供 `crypto.randomUUID`；`crypto.getRandomValues` 在 http 下也能用。
 */
export function randomId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6]! & 0x0f) | 0x40;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
