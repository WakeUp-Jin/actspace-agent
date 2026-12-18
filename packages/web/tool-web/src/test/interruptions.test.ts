import { describe, expect, it, vi } from "vitest";
import type { ToolExecutionContext } from "@actspace/tool-runtime";
import { createNodeWebToolPorts } from "../node-ports.js";

const context = (signal = new AbortController().signal) => ({ signal }) as ToolExecutionContext;
const page = { url: "https://example.com/reader" };
const resolveHostname = async () => ["93.184.216.34"];

describe("web tool interruptions", () => {
  it.each(["before", "during"])("never tries another search after cancellation %s the first request", async (stage) => {
    const controller = new AbortController();
    if (stage === "before") controller.abort();
    const fetchImpl = vi.fn(async () => {
      controller.abort();
      throw new Error("stopped");
    });
    const ports = createNodeWebToolPorts({ credentials: { tavily: "test", exa: "test" }, fetchImpl });
    const result = await ports.web!({ action: "search", query: "中文" }, context(controller.signal));
    expect(result.failure).toMatchObject({ code: "WEB_SEARCH_CANCELLED", retryable: false });
    expect(fetchImpl).toHaveBeenCalledTimes(stage === "before" ? 0 : 1);
  });

  it.each(["headers", "body"])("recognizes cancellation while waiting for %s", async (stage) => {
    const controller = new AbortController();
    const ports = createNodeWebToolPorts({ resolveHostname, requestPage: async () => {
      if (stage === "headers") { controller.abort(); throw controller.signal.reason; }
      return new Response(new ReadableStream({
        pull(stream) { controller.abort(); stream.error(controller.signal.reason); },
      }));
    } });
    const result = await ports.web_fetch!(page, context(controller.signal));
    expect(result.failure).toMatchObject({ code: "WEB_FETCH_CANCELLED", retryable: false });
  });

  it("retries interrupted content without caching the partial response", async () => {
    const requestPage = vi.fn()
      .mockResolvedValueOnce(new Response(new ReadableStream({ start(stream) { stream.error(new Error("connection interrupted")); } })))
      .mockResolvedValueOnce(new Response("重试完成"));
    const ports = createNodeWebToolPorts({ resolveHostname, requestPage });
    const result = await ports.web_fetch!(page, context());
    expect(result.failure).toMatchObject({ code: "WEB_FETCH_FAILED", retryable: true });
    expect(JSON.stringify(await ports.web_fetch!(page, context()))).toContain("重试完成");
    expect(requestPage).toHaveBeenCalledTimes(2);
  });

  it.each([
    [503, 100, "WEB_FETCH_HTTP_ERROR"],
    [200, 6 * 1024 * 1024, "WEB_FETCH_TOO_LARGE"],
  ] as const)("releases unused page bodies for HTTP %i with %i bytes", async (status, length, code) => {
    const cancel = vi.fn();
    const requestPage = async () => new Response(new ReadableStream({ cancel }), { status, headers: { "Content-Length": String(length) } });
    const ports = createNodeWebToolPorts({ resolveHostname, requestPage });
    expect((await ports.web_fetch!(page, context())).failure?.code).toBe(code);
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  it("releases rejected search and fetch responses without consuming their bodies", async () => {
    const cancel = vi.fn();
    const fetchImpl = async () => new Response(new ReadableStream({ cancel }), { status: 403 });
    const ports = createNodeWebToolPorts({ credentials: { deepseek: "test" }, deepseekFetchApiKey: "test", resolveHostname, fetchImpl });
    expect((await ports.web_search!({ query: "offline" }, context())).failure?.code).toBe("WEB_SEARCH_FAILED");
    expect((await ports.web_fetch!(page, context())).failure?.code).toBe("WEB_FETCH_URL_DENIED");
    expect(cancel).toHaveBeenCalledTimes(2);
  });

  it("keeps an unannounced oversized body distinct from a transport error", async () => {
    const cancel = vi.fn();
    const requestPage = async () => new Response(new ReadableStream({
      start(stream) { stream.enqueue(new Uint8Array(5 * 1024 * 1024 + 1)); },
      cancel,
    }));
    const ports = createNodeWebToolPorts({ resolveHostname, requestPage });
    expect((await ports.web_fetch!(page, context())).failure).toMatchObject({ code: "WEB_FETCH_TOO_LARGE", retryable: false });
    expect(cancel).toHaveBeenCalledTimes(1);
  });
});
