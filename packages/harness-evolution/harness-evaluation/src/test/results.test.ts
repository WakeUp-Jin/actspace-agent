import { expect, it } from "vitest";
import { classifyException, ComparisonUnavailableError, compareResults, describeException, verifierEnvironmentFailure, type VersionResults } from "../results.js";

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

const exception = (kind: "agent" | "environment", type: string, message: string) => ({ trial: 1, kind, type, message });
const sampleVersion = (tasks: Record<string, ReturnType<typeof exception> | undefined>): VersionResults => ({
  summary: { meanScore: 1, totalTrials: Object.keys(tasks).length, correctTrials: 0 },
  tasks: Object.fromEntries(Object.entries(tasks).map(([name, failure]) => [name, { task: name, checksum: name, scores: [failure ? 0 : 1], attempts: [{ score: failure ? 0 : 1, inputTokens: 0, outputTokens: 0, durationMs: 0, ...(failure ? { exception: failure } : {}) }] }])),
});
const metadata = { schemaVersion: 1 as const, generatedAt: "2026-12-02T00:00:00.000Z", datasets: ["sample"], model: "fixture", place: "local" as const, trialsPerTask: 1, currentFromBaseline: false, resultDir: "/results" };

it("一道异常只写一句话：类型加第一行，多行消息补最后一行，过长截断", () => {
  expect(describeException(exception("environment", "RuntimeError", "容器不可用"))).toBe("RuntimeError：容器不可用");
  expect(describeException(exception("environment", "NonZeroAgentExitCodeError", "Agent 退出码 3；CLI 错误码：x\n\n[HARNESS_SELECTION_INVALID] 选择不一致\n"))).toBe("NonZeroAgentExitCodeError：Agent 退出码 3；CLI 错误码：x / [HARNESS_SELECTION_INVALID] 选择不一致");
  expect(describeException(exception("environment", "RuntimeError", "长".repeat(300)))).toBe(`RuntimeError：${"长".repeat(120)}…`);
  expect(describeException(exception("environment", "RuntimeError", ""))).toBe("RuntimeError");
});

it("只有一边环境异常：说明是哪一边和什么异常，不带 JSON，完整异常放在 details", () => {
  const failure = exception("environment", "NonZeroAgentExitCodeError", "Agent 退出码 3\n[HARNESS_SELECTION_INVALID] 选择不一致");
  const error = (() => { try { compareResults(sampleVersion({ "harbor/hello-world": undefined }), sampleVersion({ "harbor/hello-world": failure }), metadata); } catch (cause) { return cause; } })();
  expect(error).toBeInstanceOf(ComparisonUnavailableError);
  const { message, details } = error as ComparisonUnavailableError;
  expect(message).toBe("题目 harbor/hello-world 只有一边环境异常，无法公平比较。候选版本：第 1 次 NonZeroAgentExitCodeError：Agent 退出码 3 / [HARNESS_SELECTION_INVALID] 选择不一致");
  expect(message).not.toMatch(/[{}\[]"|"trial"/);
  expect(details).toMatchObject({ task: "harbor/hello-world", current: [], candidate: [failure] });
});

it("剔除后少于一半：列出被剔除的题和各边的异常，不带 JSON", () => {
  const failure = exception("environment", "RuntimeError", "容器不可用");
  const error = (() => { try { compareResults(sampleVersion({ a: failure, b: failure, c: failure, d: failure, e: undefined }), sampleVersion({ a: failure, b: failure, c: failure, d: failure, e: undefined }), metadata); } catch (cause) { return cause; } })() as ComparisonUnavailableError;
  expect(error.message).toBe("环境异常剔除后只剩 1/5 道题，少于一半，无法比较。剔除的题：a（当前版本 RuntimeError：容器不可用；候选版本 RuntimeError：容器不可用）；b（当前版本 RuntimeError：容器不可用；候选版本 RuntimeError：容器不可用）；c（当前版本 RuntimeError：容器不可用；候选版本 RuntimeError：容器不可用）；另有 1 道");
  expect(error.details).toMatchObject({ excludedTasks: [{ task: "a" }, { task: "b" }, { task: "c" }, { task: "d" }] });
});
