import { describeConnectError, revokedMessage } from "../connect-errors";

it("puts a malformed connection code under the code field", () => {
  expect(describeConnectError(new Error("这不是连接码，应该像 actspace://1.2.3.4:4317/K7QD-M2XP"), "code")).toEqual({ field: "connection-code", message: "这不是连接码，应该像 actspace://1.2.3.4:4317/K7QD-M2XP" });
});
it("puts the SSH tunnel code rejection under the code field", () => {
  expect(describeConnectError(new Error("手机端不能用 SSH 隧道连接码"), "code")).toEqual({ field: "connection-code", message: "手机端不能用 SSH 隧道连接码" });
});
it("puts a wrong pair code under the pair code field in manual mode", () => {
  const message = "配对码无效或已过期，请在服务器上运行 actspace-agent pair 重新生成";
  expect(describeConnectError(new Error(message), "manual")).toEqual({ field: "code", message });
  expect(describeConnectError(new Error(message), "code").field).toBe("connection-code");
});
it("puts an unreachable address under the address field in manual mode", () => {
  const result = describeConnectError(new Error("连不上 1.2.3.4:4317：确认服务器上 Agent 在运行、端口已放行，并且这个网页是 http 打开的"), "manual");
  expect(result.field).toBe("address");
  expect(result.message).not.toContain("allowedOrigins");
  expect(result.message).not.toContain("HTTPS");
});
it("keeps rate limiting and unknown errors as form messages", () => {
  expect(describeConnectError(new Error("尝试太频繁，请一分钟后再试"), "manual")).toEqual({ field: "form", message: "尝试太频繁，请一分钟后再试" });
  expect(describeConnectError("boom", "manual").field).toBe("form");
});
it("describes revoked and expired credentials", () => {
  expect(revokedMessage("revoked")).toBe("这台设备已在服务器上被移除，重新配对后才能用");
  expect(revokedMessage("unauthenticated")).toBe("登录已失效，请重新配对");
  expect(revokedMessage("ready")).toBeNull();
  expect(revokedMessage(null)).toBeNull();
});
