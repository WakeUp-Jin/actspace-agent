import { expect, it } from "vitest";
import { classifyException, verifierEnvironmentFailure } from "../results.js";

it.each(["AgentTimeoutError", "NonZeroAgentExitCodeError", "OutputTokenExceededError", "ContextWindowExceededError", "ContextLengthExceededError", "OutputLengthExceededError", "AgentSafetyRefusalError", "ContentPolicyViolationError", "UnsupportedModelParametersError"])("%s 是 Agent 成绩零分", type => {
  expect(classifyException({ exception_type: type })).toBe("agent");
});
it.each(["MemoryLimitExceededError", "SandboxLikelyOutOfMemoryError", "RuntimeError", "SandboxBuildFailedError", "EnvironmentStartTimeoutError", "VerifierTimeoutError", "RewardFileNotFoundError", "AgentSetupTimeoutError", "ResultFileReadError", "NetworkConnectionError", "ApiRateLimitError", "AgentAuthenticationError"])("%s 是环境异常", type => {
  expect(classifyException({ exception_type: type })).toBe("environment");
});
it("同一种进程退出码在安装阶段归环境；共享模块缺失也归环境", () => {
  expect(classifyException({ exception_type: "NonZeroAgentExitCodeError", exception_traceback: "await self._setup_agent() apt-get 404" })).toBe("environment");
  expect(classifyException({ exception_type: "NonZeroAgentExitCodeError" }, "HARNESS_SELECTION_INVALID")).toBe("environment");
});
it("CLI 的连接错误归环境，Agent 自己的上下文或请求错误仍记零", () => {
  for (const code of ["proxy", "network", "authentication", "permission", "quota", "rate-limit", "provider", "timeout", "malformed-stream"]) expect(classifyException({ exception_type: "NonZeroAgentExitCodeError" }, "", code)).toBe("environment");
  for (const code of ["context-overflow", "invalid-request", "unknown"]) expect(classifyException({ exception_type: "NonZeroAgentExitCodeError" }, "", code)).toBe("agent");
  expect(classifyException({ exception_type: "AgentTimeoutError" }, "", "proxy")).toBe("agent");
});
it("验证器把 QEMU 崩溃或依赖 404 写成零分也归环境；断言失败仍是成绩", () => {
  expect(verifierEnvironmentFailure("qemu: uncaught target signal 11 (Segmentation fault) - core dumped")).toContain("仿真器");
  expect(verifierEnvironmentFailure("E: Failed to fetch http://example/pytest.deb 404 Not Found")).toContain("404");
  expect(verifierEnvironmentFailure("FAILED test_outputs.py::test_answer - AssertionError: expected 404, got 500")).toBeUndefined();
});
