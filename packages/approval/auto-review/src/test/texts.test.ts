import { ContextTextRegistry } from "@actspace/context-texts";
import { EMPTY_LLM_USAGE } from "@actspace/llm-service";
import { expect, it } from "vitest";
import { createAutoReviewer } from "../review.js";
import { AUTO_REVIEW_TEXTS, REVIEW_POLICY } from "../texts.js";

it("preserves the default request and reads live policy replacements without swallowing errors", async () => {
  const requests: unknown[] = [];
  const llm = { prepareAsync: async (input: unknown) => {
    requests.push(input);
    return {
      request: { requestId: "fixture", routeId: "auto-review", model: "review-model" },
      dispatch: async () => (async function* () {
        yield { type: "done", usage: EMPTY_LLM_USAGE, stopReason: "stop", content: [{ type: "text", text: '{"approved":true}' }] };
      })(),
      release: () => {},
    };
  } };
  const recorder = { start: async () => ({ finish: async () => {} }) };
  const input = { sessionId: "s", agentRunId: "r", turnId: "t", stepId: "step", callId: "c", logicalRequestId: "logical", model: "review-model", snapshot: { action: "ls" }, signal: new AbortController().signal };
  const texts = new ContextTextRegistry();
  const entry = AUTO_REVIEW_TEXTS[0];
  const withdraw = texts.register(entry);
  const reviewer = createAutoReviewer(llm as never, recorder, (id, variables) => texts.get(id, variables));
  await createAutoReviewer(llm as never, recorder).review(input);
  await reviewer.review(input);
  expect(JSON.stringify(requests[1])).toBe(JSON.stringify(requests[0]));
  expect(requests[0]).toMatchObject({ messages: [{ role: "system", content: REVIEW_POLICY }, { role: "user", content: JSON.stringify(input.snapshot) }] });
  const restore = texts.registerBundles([{ name: "fixture", order: 0, files: [{ entryId: entry.id, path: `context/${entry.id}.md`, mode: "replace", base: texts.entry(entry.id)!.defaultDigest, text: "Policy override fixture" }] }]);
  await reviewer.review(input);
  expect(requests[2]).toMatchObject({ messages: [{ role: "system", content: "Policy override fixture" }, { role: "user", content: JSON.stringify(input.snapshot) }] });
  restore();
  await reviewer.review(input);
  expect(JSON.stringify(requests[3])).toBe(JSON.stringify(requests[0]));
  withdraw();
  await expect(reviewer.review(input)).rejects.toThrow("Unknown context text");
  expect(requests).toHaveLength(4);
});
