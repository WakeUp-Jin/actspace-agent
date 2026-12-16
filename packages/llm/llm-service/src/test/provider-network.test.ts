import { afterEach, describe, expect, it, vi } from "vitest";
import { ProviderNetworkService } from "../provider-network.js";

const connection = { apiKey: "test-only", baseUrl: "https://provider.example/v1" };
const probe = { ...connection, protocol: "openai-completions", model: "test" } as const;

describe("provider response lifetime", () => {
  afterEach(() => { vi.useRealTimers(); });

  it.each(["probe", "balance"])("keeps the %s timeout active after receiving headers", async (action) => {
    vi.useFakeTimers();
    const directFetch: typeof fetch = async (_, init) => new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("{"));
        init!.signal!.addEventListener("abort", () => controller.error(init!.signal!.reason));
        setTimeout(() => { if (!init!.signal!.aborted) controller.close(); }, 500);
      },
    }));
    const service = new ProviderNetworkService({ timeoutMs: 100, directFetch });
    const result = action === "probe"
      ? expect(service.probeCustomConnection(probe)).resolves.toMatchObject({ ok: false, errorKind: "timeout", models: null })
      : expect(service.getBalance("deepseek", { ...connection, provider: "deepseek" })).rejects.toThrow("timed out");
    await Promise.all([result, vi.advanceTimersByTimeAsync(500)]);
  });

  it("cancels unused model and balance response bodies", async () => {
    const cancel = vi.fn();
    const directFetch = async () => new Response(new ReadableStream({ cancel }), { status: 503 });
    const service = new ProviderNetworkService({ directFetch });
    await expect(service.probeCustomConnection(probe)).resolves.toMatchObject({ ok: false, statusCode: 503 });
    await expect(service.getBalance("deepseek", { ...connection, provider: "deepseek" })).rejects.toThrow("request failed");
    expect(cancel).toHaveBeenCalledTimes(2);
  });
});
