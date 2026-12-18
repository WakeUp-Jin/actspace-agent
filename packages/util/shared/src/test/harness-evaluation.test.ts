import { describe, expect, it } from "vitest";
import { evaluationHarborInstallProblem, evaluationOutcomeProblem, evaluationProviderConnectProblem, evaluationProviderProblem, evaluationReplayProblem, maskCredential } from "../harness-evaluation";

describe("evaluationOutcomeProblem", () => {
  it("names a missing or wrong status", () => {
    expect(evaluationOutcomeProblem(undefined)).toContain("object");
    expect(evaluationOutcomeProblem({})).toContain("status");
    expect(evaluationOutcomeProblem({ status: "passed" })).toContain("report");
  });

  it("requires a non-empty message on not-evaluated and unsupported", () => {
    expect(evaluationOutcomeProblem({ status: "unsupported", message: "" })).toContain("message");
    expect(evaluationOutcomeProblem({ status: "not-evaluated", reason: "timeout", message: "" })).toContain("message");
    expect(evaluationOutcomeProblem({ status: "not-evaluated", reason: "timeout", message: "超时", logPath: 1 })).toContain("logPath");
    expect(evaluationOutcomeProblem({ status: "not-evaluated", reason: "no-model", message: "没有默认模型" })).toBeUndefined();
  });

  it("validates replay evidence even when Harbor did not run", () => {
    const replay = { status: "ran", sessions: [{ sessionId: "s1", status: "ran", verdict: "improved", reason: "Fewer retries", tracePaths: { current: "current.json", candidate: "candidate.json" }, judgeOrder: ["candidate", "current"], modelFallback: true }] };
    expect(evaluationOutcomeProblem({ status: "unsupported", message: "Host plugin", replay })).toBeUndefined();
    expect(evaluationReplayProblem({ status: "skipped", reason: "No sessions", sessions: [] })).toBeUndefined();
    expect(evaluationReplayProblem({ status: "ran", sessions: [{ sessionId: "s2", status: "skipped", reason: "Attachments" }] })).toBeUndefined();
    for (const [field, value] of Object.entries({ verdict: "better", tracePaths: undefined, judgeOrder: ["current", "current"], modelFallback: "yes", reason: "" })) {
      expect(evaluationOutcomeProblem({ status: "unsupported", message: "Host plugin", replay: { ...replay, sessions: [{ ...replay.sessions[0], [field]: value }] } })).toContain(field);
    }
    expect(evaluationReplayProblem({ ...replay, status: ["ran"] })).toContain("status");
    expect(evaluationReplayProblem({ ...replay, sessions: [{ ...replay.sessions[0], judgeOrder: [["current"], ["candidate"]] }] })).toContain("judgeOrder");
    expect(evaluationReplayProblem({ ...replay, sessions: [{ ...replay.sessions[0], verdict: ["same"] }] })).toContain("verdict");
    expect(evaluationReplayProblem({ ...replay, sessions: Array.from({ length: 4 }, () => replay.sessions[0]) })).toContain("3");
  });
});

describe("maskCredential", () => {
  it("keeps the first and last 4 characters of a long value, only the last 2 of a short one", () => {
    expect(maskCredential("ak-1234567890abcd")).toBe("ak-1…abcd");
    expect(maskCredential("123456789012")).toBe("1234…9012");
    expect(maskCredential("12345678901")).toBe("…01");
    expect(maskCredential("short")).toBe("…rt");
    expect(maskCredential("")).toBe("…");
  });
});

describe("evaluationProviderConnectProblem", () => {
  it("accepts the shapes the dialog can send", () => {
    for (const input of [
      { provider: "modal" },
      { provider: "modal", tokenId: "ak-FAKE", tokenSecret: "as-FAKE" },
      { provider: "modal", tokenId: "", tokenSecret: "" },
      { provider: "daytona" },
      { provider: "daytona", apiKey: "dtn_fake" },
      { provider: "daytona", apiUrl: "https://example.test/api" },
      { provider: "daytona", apiUrl: "" },
      { provider: "daytona", apiUrl: "HTTPS://example.test/api" },
    ]) expect(evaluationProviderConnectProblem(input)).toBeUndefined();
  });

  it("names the bad shape", () => {
    expect(evaluationProviderConnectProblem({ provider: "e2b" })).toContain("provider");
    expect(evaluationProviderConnectProblem({ provider: "modal", tokenId: "ak-FAKE" })).toContain("together");
    expect(evaluationProviderConnectProblem({ provider: "modal", tokenSecret: "as-FAKE" })).toContain("together");
    expect(evaluationProviderConnectProblem({ provider: "modal", apiKey: "dtn_fake" })).toContain("apiKey");
    expect(evaluationProviderConnectProblem({ provider: "daytona", tokenId: "ak-FAKE" })).toContain("tokenId");
    expect(evaluationProviderConnectProblem({ provider: "daytona", apiUrl: "ftp://x" })).toContain("apiUrl");
    expect(evaluationProviderConnectProblem({ provider: "daytona", apiKey: "k".repeat(4097) })).toContain("apiKey");
    expect(evaluationProviderConnectProblem({ provider: "daytona", apiKey: "k".repeat(4096) })).toBeUndefined();
    expect(evaluationProviderConnectProblem({ provider: "daytona", apiKey: 1 })).toContain("apiKey");
    expect(evaluationProviderConnectProblem({ provider: "modal", extra: 1 })).toContain("extra");
    for (const input of [undefined, null, "modal", 1, []]) expect(evaluationProviderConnectProblem(input)).toContain("object");
  });
});

describe("evaluationProviderProblem", () => {
  it("accepts only { provider } with a cloud provider", () => {
    expect(evaluationProviderProblem({ provider: "modal" })).toBeUndefined();
    expect(evaluationProviderProblem({ provider: "daytona" })).toBeUndefined();
    expect(evaluationProviderProblem({ provider: "local" })).toContain("provider");
    expect(evaluationProviderProblem({ provider: "modal", extra: 1 })).toContain("extra");
    expect(evaluationProviderProblem({})).toContain("provider");
    for (const input of [undefined, "modal", []]) expect(evaluationProviderProblem(input)).toContain("object");
  });
});

describe("evaluationHarborInstallProblem", () => {
  it("accepts an empty object and an http(s) proxy, blank counts as not given", () => {
    expect(evaluationHarborInstallProblem({})).toBeUndefined();
    expect(evaluationHarborInstallProblem({ proxyUrl: undefined })).toBeUndefined();
    expect(evaluationHarborInstallProblem({ proxyUrl: "" })).toBeUndefined();
    expect(evaluationHarborInstallProblem({ proxyUrl: "   " })).toBeUndefined();
    expect(evaluationHarborInstallProblem({ proxyUrl: "HTTP://a" })).toBeUndefined();
    expect(evaluationHarborInstallProblem({ proxyUrl: " https://127.0.0.1:7897 " })).toBeUndefined();
    expect(evaluationHarborInstallProblem({ proxyUrl: `http://${"a".repeat(4089)}` })).toBeUndefined();
  });

  it("names the bad shape", () => {
    expect(evaluationHarborInstallProblem({ proxyUrl: "ftp://x" })).toContain("proxyUrl");
    expect(evaluationHarborInstallProblem({ proxyUrl: "socks5://127.0.0.1:7897" })).toContain("proxyUrl");
    expect(evaluationHarborInstallProblem({ proxyUrl: 1 })).toContain("proxyUrl");
    expect(evaluationHarborInstallProblem({ proxyUrl: `http://${"a".repeat(4090)}` })).toContain("too long");
    expect(evaluationHarborInstallProblem({ proxyUrl: "http://a", extra: 1 })).toContain("extra");
    expect(evaluationHarborInstallProblem({ provider: "modal" })).toContain("provider");
    for (const input of [undefined, null, "http://a", 1, []]) expect(evaluationHarborInstallProblem(input)).toContain("object");
  });
});
