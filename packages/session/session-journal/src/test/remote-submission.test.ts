import { expect, it, vi } from "vitest";

it("shares a remote identity across isolated copies without sharing Host codec state", async () => {
  const host = await import("../remote-submission.js");
  vi.resetModules();
  const runner = await import("../remote-submission.js");
  expect(host.isRemoteSubmission).not.toBe(runner.isRemoteSubmission);
  expect(host.REMOTE_SUBMISSION_EVENT).toBe(runner.REMOTE_SUBMISSION_EVENT);
  const intent = { turnId: "t", hostId: "h", sessionId: "s", submissionId: "a", content: "run", cursor: 1 };
  for (const copy of [host, runner]) {
    expect(copy.isRemoteSubmission(structuredClone(intent))).toBe(true);
    expect(copy.isRemoteSubmission({ ...intent, submissionId: "" })).toBe(false);
    expect(copy.isRemoteSubmission({ ...intent, spaceContext: { system: 1 } })).toBe(false);
  }
});
