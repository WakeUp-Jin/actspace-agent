import { afterEach, expect, it, vi } from "vitest";

afterEach(() => { vi.unstubAllGlobals(); });

it("installs a complete shell, then claims the page without removing unrelated caches", async () => {
  const worker = Object.assign(new EventTarget(), { clients: { claim: vi.fn() } });
  const assets = ["/assets/main-123.js", "/assets/main-456.css"];
  const addAll = vi.fn();
  const cache = {
    open: vi.fn(async () => ({ addAll })),
    keys: async () => ["actspace-previous", "actspace-test", "other"],
    delete: vi.fn(),
  };
  vi.stubGlobal("self", worker);
  vi.stubGlobal("caches", cache);
  vi.stubGlobal("__SHELL_ASSETS__", assets);
  await import("../sw");
  const run = async (name: string) => {
    const waitUntil = vi.fn<(work: Promise<unknown>) => void>();
    worker.dispatchEvent(Object.assign(new Event(name), { waitUntil }));
    expect(waitUntil).toHaveBeenCalledOnce();
    await waitUntil.mock.calls[0][0];
  };
  await run("install");
  expect(cache.open).toHaveBeenCalledWith("actspace-test");
  expect(addAll).toHaveBeenCalledWith(["/", ...assets]);
  expect(worker.clients.claim).not.toHaveBeenCalled();
  await run("activate");
  expect(cache.delete.mock.calls).toEqual([["actspace-previous"]]);
  expect(worker.clients.claim).toHaveBeenCalledOnce();
});
