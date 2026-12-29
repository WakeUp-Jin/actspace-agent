import { expect, it } from "vitest";
import { manifest } from "../manifest.js";
import { TEXTS } from "../texts.js";
import { fixture } from "./fixture.js";

it("defaults off, exposes no fallback on an unsupported Host and never starts a provider", async () => {
  expect(manifest.display).toMatchObject({ defaultEnabled: false, canDisable: true, scope: "session" });
  const { ctx, runtime, provider, texts } = await fixture(false);
  expect(runtime.registry.listDefinitions()).toEqual([]);
  expect(texts.list("tool/computer_use/")).toEqual([]);
  expect(provider.selections).toBe(0);
  await ctx.fiber.dispose();
});

it("registers exactly one exclusive Agent tool, its parameter texts and disposable messages on each load", async () => {
  const { ctx, runtime, texts, load, provider } = await fixture();
  const check = () => {
    expect(runtime.registry.listDefinitions()).toMatchObject([{
      name: "computer_use", concurrency: "exclusive", sensitiveArgumentPaths: ["/text", "/marks"], modes: ["agent"],
      effects: [{ capabilityId: "computer-use" }],
    }]);
    const short = texts.get("tool/computer_use/description");
    expect(short.length).toBeLessThan(700);
    expect(texts.entry("skills/computer-use")?.owner).toMatchObject({ kind: "builtin", embeddedSkill: true });
    const description = short + texts.get("skills/computer-use");
    expect(description).toContain("untrusted");
    expect(description).toContain("independent control by default");
    expect(description).toContain("Guide and preview never send inputs");
    expect(description).toContain("requestDirect=true");
    expect(description).toContain("Never ask the user to switch apps");
    expect(description).toContain("open or restore");
    expect(description).toContain("use wait once");
    expect(description).toMatch(/single left click.*new observation.*type or key/);
    expect(description).toContain("Never automatically replay an input if delivery is sent or unknown");
    expect(texts.get("tool/computer_use/params/frameId")).toContain("live");
    for (const { id } of TEXTS) expect(texts.entry(id)).toBeDefined();
  };
  check();
  await ctx.fiber.dispose();
  expect(runtime.registry.listDefinitions()).toEqual([]);
  expect(texts.list("tool/computer_use/")).toEqual([]);
  expect(texts.list("message/computer-use/")).toEqual([]);
  expect(texts.entry("skills/computer-use")).toBeUndefined();
  const replacement = await load();
  check();
  expect(provider.selections).toBe(0);
  await replacement.fiber.dispose();
});

it("aborts an in-flight observation when the Harness unregisters the tool", async () => {
  const { controller, provider, run, ctx, runtime } = await fixture();
  await controller.select("s");
  const entered = Promise.withResolvers<void>();
  provider.beforeCapture = signal => new Promise(resolve => {
    entered.resolve();
    signal.addEventListener("abort", () => resolve(), { once: true });
  });
  const pending = run({ action: "screenshot" });
  await entered.promise;
  await ctx.fiber.dispose();
  expect((await pending).status).not.toBe("completed");
  expect(provider.releases).toBe(1);
  expect(provider.captures).toEqual([]);
  expect(runtime.registry.listDefinitions()).toEqual([]);
});
