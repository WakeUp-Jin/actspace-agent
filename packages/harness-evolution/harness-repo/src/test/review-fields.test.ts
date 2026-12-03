import { expect, it } from "vitest";
import { evaluationSummary } from "../review-fields.js";

it.each(["skipped", "error"] as const)("keeps %s replay reasons and the evaluation log in commit summaries", status => {
  const summary = evaluationSummary({ status: "not-evaluated", reason: "environment", message: "Docker unavailable", logPath: "/eval/check.log", replay: { status, reason: "workspace unavailable", sessions: [] } });
  expect(summary).toContain("未评估：Docker unavailable");
  expect(summary).toContain("日志 /eval/check.log");
  expect(summary).toContain(`${status === "error" ? "回放失败" : "未回放"}：workspace unavailable`);
  expect(summary).not.toContain("回放 0 个会话");
});
