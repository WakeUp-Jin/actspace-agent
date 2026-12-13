import { describe, expect, it } from "vitest";
import type { UsableModelView } from "@actspace/shared";
import { chatModelDefaults, resolvePreferredChatModel } from "../model-selection";

const usableModels: UsableModelView[] = [
  {
    key: "deepseek:deepseek-flash",
    label: "deepseek-flash",
    provider: "deepseek",
    apiModel: "deepseek-v4-flash",
    contextWindow: 1_000_000,
    thinkingDefault: false,
    capabilities: { input: ["text"], toolUse: "verified", reasoning: false, thinkingToggle: false },
  },

];

describe("resolvePreferredChatModel", () => {
  it("normalizes a legacy configured id to its provider-qualified model key", () => {
    expect(resolvePreferredChatModel("deepseek:deepseek-v4-pro", usableModels)).toBe(
      "deepseek:deepseek-flash",
    );
  });

  it("uses the current DeepSeek Flash default when no explicit default is set", () => {
    expect(resolvePreferredChatModel(null, usableModels)).toBe(
      "deepseek:deepseek-flash",
    );
  });

  it("keeps an exact installed key even when a legacy alias exists", () => {
    const key = "deepseek:deepseek-v4-pro";
    expect(resolvePreferredChatModel(key, [...usableModels, { ...usableModels[0], key }])).toBe(key);
    expect(resolvePreferredChatModel("deepseek:deepseek-flash", [{ ...usableModels[0], key }])).toBe(key);
  });
});

describe("chatModelDefaults", () => {
  const installed: UsableModelView = {
    ...usableModels[0], thinkingDefault: true,
    capabilities: { ...usableModels[0].capabilities, reasoning: true, thinkingToggle: true, reasoningEfforts: ["low", "high"], reasoningDefaultEffort: "low" },
  };
  const binding = { defaultChat: installed.key, utility: null, subagentDefaultModel: null };

  it("applies only the chat effort to the bound model and leaves the catalog unchanged", () => {
    const other: UsableModelView = { ...installed, key: "kimi:another" };
    const { models } = chatModelDefaults({ ...binding, thinking: { chat: "high" } }, [other, installed]);
    expect(models[0]).toBe(other);
    expect(models[1].capabilities.reasoningDefaultEffort).toBe("high");
    expect(installed.capabilities.reasoningDefaultEffort).toBe("low");
  });

  it("respects off and leaves unsupported levels and mandatory thinking alone", () => {
    const off = { ...binding, thinking: { chat: "off" as const } };
    expect(chatModelDefaults(off, [installed]).models[0].thinkingDefault).toBe(false);
    const mandatory = { ...installed, capabilities: { ...installed.capabilities, reasoningMandatory: true } };
    expect(chatModelDefaults(off, [mandatory]).models[0]).toBe(mandatory);
    expect(chatModelDefaults({ ...binding, thinking: { chat: "max" } }, [installed]).models[0]).toBe(installed);
  });
});
