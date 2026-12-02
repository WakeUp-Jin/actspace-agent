import { describe, expect, it } from "vitest";
import { evaluationOutcomeProblem } from "../harness-evaluation";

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
});
