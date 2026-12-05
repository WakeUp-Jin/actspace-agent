import { describe, expect, it } from "vitest";
import { SUBSCRIPTION_SERVICE_ID } from "@actspace/shared";
import { SUBSCRIPTION_SERVICE } from "@actspace/subscription";
import { apply, inject } from "../plugin.js";
import { manifest } from "../manifest.js";
import { IM_EMAIL_SERVICE, IM_EMAIL_SERVICE_ID } from "../service-keys.js";
import { accountPresets, configSchema } from "../service.js";

function fakeContext(services: Record<string, unknown>) {
  const provided = new Map<string, unknown>();
  const effects: (() => void)[] = [];
  const ctx = { effect: (fn: () => unknown) => { const cleanup = fn(); if (typeof cleanup === "function") effects.push(cleanup as () => void); }, get: (id: string) => provided.get(id) ?? services[id], provide: (id: string, value: unknown) => { provided.set(id, value); } };
  return { ctx: ctx as never, provided, dispose: () => effects.forEach(cleanup => { cleanup(); }) };
}

describe("im-email", () => {
  it("declares the services it needs and provides", () => {
    expect([...inject]).toEqual([...(manifest.behaviors[0]?.injects ?? [])]);
    expect(manifest.behaviors[0]?.provides).toEqual([IM_EMAIL_SERVICE_ID]);
    expect(SUBSCRIPTION_SERVICE.id).toBe(SUBSCRIPTION_SERVICE_ID);
  });

  it("fails at load time when the subscription service is missing", () => {
    expect(() => apply(fakeContext({}).ctx)).toThrow("requires im.subscription");
  });

  it("unregisters its source when the plugin is disposed", () => {
    let disposed = false;
    const subscription = { registerSource: () => () => { disposed = true; } };
    const context = fakeContext({ [SUBSCRIPTION_SERVICE_ID]: subscription });
    apply(context.ctx);
    expect(disposed).toBe(false);
    context.dispose();
    expect(disposed).toBe(true);
  });

  it("two copies installed side by side do not share state", () => {
    const registrations: unknown[] = [];
    const subscription = { registerSource: (value: unknown) => { registrations.push(value); return () => {}; } };
    const first = fakeContext({ [SUBSCRIPTION_SERVICE_ID]: subscription });
    const second = fakeContext({ [SUBSCRIPTION_SERVICE_ID]: subscription });
    apply(first.ctx);
    apply(second.ctx);
    const one = first.provided.get(IM_EMAIL_SERVICE.id);
    const two = second.provided.get(IM_EMAIL_SERVICE.id);
    expect(one).toMatchObject({ kind: "email", registered: true });
    expect(one).not.toBe(two);
    expect(registrations).toHaveLength(2);
  });

  it("registers as a channel named after the mailbox, with no routing", () => {
    const registrations: { definition: Record<string, unknown> }[] = [];
    const subscription = { registerSource: (value: { definition: Record<string, unknown> }) => { registrations.push(value); return () => {}; } };
    apply(fakeContext({ [SUBSCRIPTION_SERVICE_ID]: subscription }).ctx);
    expect(registrations[0]!.definition.channel).toEqual({ nameFrom: "email" });
    expect(registrations[0]!.definition.accountPresets).toBe(accountPresets);
  });

  it("keeps the mailbox and password outside, the server fields in advanced settings", () => {
    const advanced = configSchema.account.filter(field => field.advanced).map(field => field.key);
    expect(advanced).toEqual(["imapHost", "imapPort", "imapSecure", "smtpHost", "smtpPort", "smtpSecure"]);
    expect(configSchema.account.filter(field => !field.advanced).map(field => field.key)).toEqual(expect.arrayContaining(["email"]));
    expect(configSchema.filter.every(field => !field.advanced)).toBe(true);
  });

  it("presets cover the V1-07 suffixes and fill every server field", () => {
    const forSuffix = (suffix: string) => accountPresets.find(preset => preset.suffixes.includes(suffix));
    for (const suffix of ["qq.com", "foxmail.com"]) expect(forSuffix(suffix)?.values).toMatchObject({ imapHost: "imap.qq.com", smtpHost: "smtp.qq.com", imapPort: 993, smtpPort: 465, imapSecure: true, smtpSecure: true });
    expect(forSuffix("163.com")?.values).toMatchObject({ imapHost: "imap.163.com", smtpHost: "smtp.163.com" });
    expect(forSuffix("126.com")?.values).toMatchObject({ imapHost: "imap.126.com", smtpHost: "smtp.126.com" });
    expect(forSuffix("yeah.net")?.values).toMatchObject({ imapHost: "imap.yeah.net", smtpHost: "smtp.yeah.net" });
    expect(forSuffix("gmail.com")?.values).toMatchObject({ imapHost: "imap.gmail.com", smtpHost: "smtp.gmail.com" });
    for (const suffix of ["icloud.com", "me.com"]) expect(forSuffix(suffix)?.values).toMatchObject({ imapHost: "imap.mail.me.com", smtpHost: "smtp.mail.me.com", smtpPort: 587, smtpSecure: false });
    expect(forSuffix("outlook.com")).toBeUndefined();
    const keys = ["imapHost", "imapPort", "imapSecure", "smtpHost", "smtpPort", "smtpSecure"];
    for (const preset of accountPresets) expect(Object.keys(preset.values).sort()).toEqual([...keys].sort());
  });
});
