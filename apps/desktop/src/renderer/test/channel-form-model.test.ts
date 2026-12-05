import { describe, expect, it } from "vitest";
import type { ChannelView, SourceDefinition } from "@actspace/shared";
import {
  advancedFields, applyPreset, autoChannelName, buildChannelInput, buildTestInput, initialChannelState, outsideFields, presetMatch, routeItems, setConfigValue, setRoute,
  testPrecheck, validateChannel, type ChannelFormState,
} from "../components/settings/channels/channel-form-model";
import { MOCK_SOURCES } from "../mock/space-sources-fixture";

const source = (kind: string): SourceDefinition => MOCK_SOURCES.find((item) => item.kind === kind)!;
const FEISHU = source("feishu");
const EMAIL = source("email");
const GITHUB = source("github");

const channel = (patch: Partial<ChannelView> & Pick<ChannelView, "id" | "kind" | "name">): ChannelView => ({
  config: {}, hasSecret: true, routes: {}, filter: {}, replyAllowed: true, createdAt: "2026-12-01T00:00:00Z", updatedAt: "2026-12-01T00:00:00Z", status: { state: "connected" }, ...patch,
});

describe("渠道字段分组", () => {
  it("外面的是不带 advanced 的字段：账号字段在前，过滤字段在后", () => {
    expect(outsideFields(FEISHU).map((item) => item.field.key)).toEqual(["appId", "secret"]);
    expect(outsideFields(EMAIL).map((item) => item.field.key)).toEqual(["email", "secret", "senders"]);
    expect(outsideFields(GITHUB).map((item) => item.field.key)).toEqual(["login", "token", "repositories"]);
    expect(advancedFields(FEISHU).map((item) => item.field.key)).toEqual(["senders"]);
    expect(advancedFields(EMAIL).map((item) => item.field.key)).toEqual(["imapHost", "imapPort", "imapSecure", "smtpHost", "smtpPort", "smtpSecure"]);
  });
});

describe("自动名字", () => {
  it("飞书取 App ID 前 8 位，邮件和 GitHub 取全部，标识没填时只有来源名", () => {
    expect(autoChannelName(FEISHU, { appId: "cli_a5f2b6c7d8" })).toBe("飞书 · cli_a5f2");
    expect(autoChannelName(EMAIL, { email: "me@qq.com" })).toBe("邮件 · me@qq.com");
    expect(autoChannelName(GITHUB, { login: "wakeup" })).toBe("GitHub · wakeup");
    expect(autoChannelName(FEISHU, { appId: "  " })).toBe("飞书");
  });
});

describe("邮箱后缀预填", () => {
  const fresh = () => initialChannelState(EMAIL, undefined, "spc_1");

  it("后缀对上就填服务器；改了地址后缀重新填", () => {
    let state = setConfigValue(EMAIL, fresh(), "email", "me@qq.com");
    expect(state.config).toMatchObject({ imapHost: "imap.qq.com", smtpHost: "smtp.qq.com", imapPort: "993", smtpPort: "465", imapSecure: true });
    state = setConfigValue(EMAIL, state, "email", "me@163.com");
    expect(state.config).toMatchObject({ imapHost: "imap.163.com", smtpHost: "smtp.163.com" });
    state = setConfigValue(EMAIL, state, "email", "me@icloud.com");
    expect(state.config).toMatchObject({ smtpHost: "smtp.mail.me.com", smtpPort: "587", smtpSecure: false });
  });

  it("手动改过的字段不被覆盖，没改的照样跟着换", () => {
    let state = setConfigValue(EMAIL, fresh(), "email", "me@qq.com");
    state = setConfigValue(EMAIL, state, "imapHost", "mail.mine.com");
    expect(state.touched).toContain("imapHost");
    state = setConfigValue(EMAIL, state, "email", "me@163.com");
    expect(state.config).toMatchObject({ imapHost: "mail.mine.com", smtpHost: "smtp.163.com" });
  });

  it("没认出的后缀不动已有的值，并说「没认出」；认出了说「按 {后缀} 自动填好了」", () => {
    const known = setConfigValue(EMAIL, fresh(), "email", "me@qq.com");
    expect(presetMatch(EMAIL, known.config)).toEqual({ kind: "known", suffix: "qq.com" });
    const unknown = setConfigValue(EMAIL, known, "email", "me@corp.example");
    expect(presetMatch(EMAIL, unknown.config)).toEqual({ kind: "unknown" });
    expect(unknown.config.imapHost).toBe("imap.qq.com");
    expect(presetMatch(EMAIL, { email: "no-at-sign" })).toBeNull();
    expect(presetMatch(FEISHU, { appId: "x@y.com" })).toBeNull();
  });

  it("编辑已有渠道：和预填一样的字段跟着换，不一样的算手动改过", () => {
    const saved = channel({ id: "ac3", kind: "email", name: "邮件 · me", config: { email: "me@qq.com", imapHost: "imap.qq.com", imapPort: 993, imapSecure: true, smtpHost: "smtp.mine.com", smtpPort: 465, smtpSecure: true } });
    const state = initialChannelState(EMAIL, saved, "spc_1");
    expect(state.touched).toEqual(["smtpHost"]);
    expect(applyPreset(EMAIL, setConfigValue(EMAIL, state, "email", "me@163.com")).config).toMatchObject({ imapHost: "imap.163.com", smtpHost: "smtp.mine.com" });
  });

  it("编辑一个没对上预填的渠道：预填会动到的字段都算手动改过，换后缀也不动它们", () => {
    const saved = channel({ id: "ac3", kind: "email", name: "邮件 · me", config: { email: "me@corp.example", imapHost: "mail.corp.example", imapPort: 993, imapSecure: true, smtpHost: "mail.corp.example", smtpPort: 465, smtpSecure: true } });
    const state = setConfigValue(EMAIL, initialChannelState(EMAIL, saved, "spc_1"), "email", "me@qq.com");
    expect(state.config).toMatchObject({ imapHost: "mail.corp.example", smtpHost: "mail.corp.example" });
  });
});

describe("校验和检查前的提示", () => {
  it("飞书：先 App ID，再 App Secret，再没 Space", () => {
    const state = initialChannelState(FEISHU, undefined, "");
    expect(validateChannel(FEISHU, state)).toBe("先填 App ID");
    const withId = setConfigValue(FEISHU, state, "appId", "cli_x");
    expect(validateChannel(FEISHU, withId)).toBe("先填 App Secret");
    const withSecret = { ...withId, secret: "s" };
    expect(validateChannel(FEISHU, withSecret)).toBe("先选消息送到哪个 Space");
    expect(validateChannel(FEISHU, { ...withSecret, spaceId: "spc_1" })).toBeNull();
  });

  it("已经设过密钥的渠道不用再填；邮件白名单和 GitHub 仓库沿用现有文案", () => {
    const saved = channel({ id: "ac1", kind: "feishu", name: "飞书", config: { appId: "cli_x" }, spaceId: "spc_1" });
    expect(validateChannel(FEISHU, initialChannelState(FEISHU, saved, "spc_1"), saved)).toBeNull();
    const email = setConfigValue(EMAIL, { ...initialChannelState(EMAIL, undefined, "spc_1"), secret: "pw" }, "email", "me@qq.com");
    expect(validateChannel(EMAIL, email)).toBe("发信人白名单不能空，至少填一个");
    const github = { ...initialChannelState(GITHUB, undefined, "spc_1"), secret: "t" };
    expect(validateChannel(GITHUB, setConfigValue(GITHUB, github, "login", "me"))).toBe("填一个仓库，例如 shop/payments");
  });

  it("高级设置里的必填字段（没认出后缀的邮件）也拦保存", () => {
    let state = setConfigValue(EMAIL, { ...initialChannelState(EMAIL, undefined, "spc_1"), secret: "pw" }, "email", "me@corp.example");
    state = { ...state, filter: { senders: "a@corp.example" } };
    expect(validateChannel(EMAIL, state)).toBe("先填 IMAP 服务器");
  });

  it("检查前就知道不行：写还没填哪几项", () => {
    const state = initialChannelState(FEISHU, undefined, "spc_1");
    expect(testPrecheck(FEISHU, state)).toBe("还没填 App ID 和 App Secret，没法检查");
    expect(testPrecheck(FEISHU, { ...state, secret: "s" })).toBe("还没填 App ID，没法检查");
    expect(testPrecheck(FEISHU, setConfigValue(FEISHU, { ...state, secret: "s" }, "appId", "cli_x"))).toBeNull();
  });
});

describe("提交的内容", () => {
  it("名字空着就不给，让后端按自动名字存；没动密钥就不给密钥", () => {
    const saved = channel({ id: "ac1", kind: "feishu", name: "飞书 · cli_a1b2", config: { appId: "cli_a1b2c3d4" }, spaceId: "spc_1", routes: { oc_1: "spc_2" } });
    const state = { ...initialChannelState(FEISHU, saved, "spc_1"), name: "" };
    const input = buildChannelInput(FEISHU, state, saved);
    expect(input).toEqual({ id: "ac1", kind: "feishu", config: { appId: "cli_a1b2c3d4" }, spaceId: "spc_1", routes: { oc_1: "spc_2" }, filter: { senders: [] }, replyAllowed: true });
    expect(input).not.toHaveProperty("secret");
    expect(input).not.toHaveProperty("name");
  });

  it("routes 去掉「跟默认走」的和指定给默认 Space 的；GitHub 再去掉已经不在仓库列表里的", () => {
    let feishu = initialChannelState(FEISHU, undefined, "spc_1");
    feishu = setRoute(setRoute(setRoute(feishu, "oc_1", "spc_2"), "oc_2", "spc_1"), "oc_3", "");
    expect(buildChannelInput(FEISHU, feishu).routes).toEqual({ oc_1: "spc_2" });
    const base = initialChannelState(GITHUB, undefined, "spc_1");
    let github: ChannelFormState = { ...base, filter: { ...base.filter, repositories: "shop/a\nshop/b" } };
    github = setRoute(setRoute(github, "shop/b", "spc_2"), "shop/gone", "spc_2");
    expect(buildChannelInput(GITHUB, github).routes).toEqual({ "shop/b": "spc_2" });
  });

  it("账号字段按类型转回去：端口是数字，开关是布尔；密钥只在填了时给", () => {
    let email = setConfigValue(EMAIL, { ...initialChannelState(EMAIL, undefined, "spc_1"), secret: "pw", filter: { senders: "a@b.com\nc@d.com" } }, "email", "me@qq.com");
    email = { ...email, name: " 客服邮箱 " };
    expect(buildChannelInput(EMAIL, email)).toMatchObject({
      kind: "email", name: "客服邮箱", secret: "pw", spaceId: "spc_1",
      config: { email: "me@qq.com", imapHost: "imap.qq.com", imapPort: 993, imapSecure: true, smtpPort: 465, smtpSecure: true },
      filter: { senders: ["a@b.com", "c@d.com"] },
    });
  });

  it("检查连接用表单里的凭据；没保存过的渠道 id 是空串，已保存的密钥留空时不带密钥", () => {
    const fresh = setConfigValue(FEISHU, { ...initialChannelState(FEISHU, undefined, "spc_1"), secret: "s" }, "appId", "cli_a5f2b6c7");
    expect(buildTestInput(FEISHU, fresh).account).toEqual({ id: "", name: "飞书 · cli_a5f2", config: { appId: "cli_a5f2b6c7" }, secret: "s" });
    const saved = channel({ id: "ac1", kind: "feishu", name: "飞书 · x", config: { appId: "cli_x" } });
    expect(buildTestInput(FEISHU, initialChannelState(FEISHU, saved, "spc_1"), saved).account).toEqual({ id: "ac1", name: "飞书 · x", config: { appId: "cli_x" } });
  });
});

describe("按群 / 按仓库指定的行", () => {
  it("飞书：可选项没拿到之前只列已经指定的；拿到后，不在里面的已指定项标记「已不在」", () => {
    const state = { ...initialChannelState(FEISHU, undefined, "spc_1"), routes: { oc_gone: "spc_2", oc_1: "spc_2" } };
    expect(routeItems(FEISHU, state, null)).toEqual([{ key: "oc_gone", label: "oc_gone", gone: false }, { key: "oc_1", label: "oc_1", gone: false }]);
    expect(routeItems(FEISHU, state, [{ key: "oc_1", label: "产品讨论群" }, { key: "oc_2", label: "客服值班" }])).toEqual([
      { key: "oc_1", label: "产品讨论群", gone: false },
      { key: "oc_2", label: "客服值班", gone: false },
      { key: "oc_gone", label: "oc_gone", gone: true },
    ]);
  });

  it("GitHub：取表单里仓库列表现在填的；邮件没有这一块", () => {
    const github = { ...initialChannelState(GITHUB, undefined, "spc_1"), filter: { repositories: "shop/a\nshop/b" } };
    expect(routeItems(GITHUB, github, null).map((item) => item.key)).toEqual(["shop/a", "shop/b"]);
    expect(routeItems(EMAIL, initialChannelState(EMAIL, undefined, "spc_1"), null)).toEqual([]);
  });
});
