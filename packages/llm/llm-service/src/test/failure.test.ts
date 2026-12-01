import { describe, expect, it } from "vitest";
import { isLlmRuntimeError, LlmRuntimeError, providerCodeFromUnknown, retryAfterMsFromUnknown, type LlmFailure } from "../failure.js";
import { isProviderProxyError, ProviderProxyError } from "../provider-proxy.js";

describe("LLM structured failure helpers", () => {
  it("parses Retry-After seconds, HTTP dates, and explicit millisecond fields", () => {
    expect(retryAfterMsFromUnknown({ retryAfterMs: 1250 })).toBe(1250);
    expect(retryAfterMsFromUnknown({ retryAfter: "2" })).toBe(2000);
    expect(retryAfterMsFromUnknown({ headers: { "retry-after": "3" } })).toBe(3000);
    expect(retryAfterMsFromUnknown({ headers: new Headers({ "retry-after": "4" }) })).toBe(4000);
  });

  it("preserves provider codes from public SDK error shapes", () => {
    expect(providerCodeFromUnknown({ code: "rate_limit_exceeded" })).toBe("rate_limit_exceeded");
    expect(providerCodeFromUnknown({ error: { code: "overloaded" } })).toBe("overloaded");
    expect(providerCodeFromUnknown({ message: "no code" })).toBeUndefined();
  });

  it("recognizes errors by shape, including one built by another copy of the class", () => {
    // A copied plugin bundles its own copy of the class; instanceof fails across copies.
    class CopiedLlmRuntimeError extends Error {
      override readonly name = "LlmRuntimeError";
      constructor(readonly failure: LlmFailure) { super(failure.message); }
    }
    const copied = new CopiedLlmRuntimeError({ kind: "network", message: "offline", retryable: true, attempt: 1 });
    expect(copied instanceof LlmRuntimeError).toBe(false);
    expect(isLlmRuntimeError(copied)).toBe(true);
    expect(isLlmRuntimeError(new LlmRuntimeError({ kind: "network", message: "offline", retryable: true, attempt: 1 }))).toBe(true);
    expect(isLlmRuntimeError(new Error("plain"))).toBe(false);
    expect(isLlmRuntimeError({ name: "LlmRuntimeError" })).toBe(false);

    class CopiedProviderProxyError extends Error { override readonly name = "ProviderProxyError"; }
    expect(isProviderProxyError(new CopiedProviderProxyError("x"))).toBe(true);
    expect(isProviderProxyError(new ProviderProxyError())).toBe(true);
    expect(isProviderProxyError(new Error("x"))).toBe(false);
  });
});
