import { describe, expect, it } from "vitest";
import { evaluationOutcomeProblem, evaluationReplayProblem } from "../harness-evaluation";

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
