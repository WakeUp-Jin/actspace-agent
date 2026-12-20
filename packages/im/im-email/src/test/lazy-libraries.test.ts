import { EventEmitter } from "node:events";
import { expect, it, vi } from "vitest";
import type { SourceRuntimeAccount } from "@actspace/shared";

// Counts how often each mail library is evaluated. With static imports in service.ts both would be evaluated while service.ts loads, before any call.
const loads = vi.hoisted(() => ({ imapflow: 0, nodemailer: 0 }));
vi.mock("imapflow", () => {
  loads.imapflow += 1;
  return { ImapFlow: class extends EventEmitter { connect = async () => {}; mailboxOpen = async () => ({ uidValidity: 1n }); close() {} } };
});
vi.mock("nodemailer", () => {
  loads.nodemailer += 1;
  return { default: { createTransport: () => ({ verify: async () => true, close() {} }) } };
});

const account: SourceRuntimeAccount = { id: "a", name: "Mail", config: { email: "me@example.org", imapHost: "imap.example.org", smtpHost: "smtp.example.org" }, secret: "example" };
const filter = { senders: ["friend@example.org"] };

it("loads imapflow and nodemailer when a mailbox is first connected, not when the plugin module loads", async () => {
  const { createEmailSource } = await import("../service.js");
  const source = createEmailSource();
  // Checks that need no network do not load them either.
  expect(source.validateChannel({ config: account.config, filter })).toBeUndefined();
  expect(await source.test({ account, filter: { senders: [] } })).toMatchObject({ ok: false });
  expect(await source.test({ account: { ...account, secret: undefined }, filter })).toMatchObject({ ok: false });
  expect(loads).toEqual({ imapflow: 0, nodemailer: 0 });

  expect(await source.test({ account, filter })).toEqual({ ok: true, message: "IMAP 收信和 SMTP 发信连接正常。" });
  expect(loads).toEqual({ imapflow: 1, nodemailer: 1 });
});
