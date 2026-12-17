import { describe, expect, it } from "vitest";
import type { EvaluationEnvironmentStatus, EvaluationProviderStatus } from "@actspace/shared";
import { cardAction, cardFoot, connectInput, connectProblem, connectReady, parseDataset } from "../components/settings/evolution/evolution-settings-model";

const none: EvaluationProviderStatus = { connected: false, component: "missing" };
const ready: EvaluationProviderStatus = { connected: true, label: "ak-F…0000", component: "installed" };

function status(overrides: Partial<EvaluationEnvironmentStatus> = {}): EvaluationEnvironmentStatus {
  return { base: { ok: true }, local: { ok: true }, modal: none, daytona: none, ...overrides };
}

describe("cardFoot", () => {
  it("本机 Docker：还没拿到状态、已就绪、没运行", () => {
    expect(cardFoot("local", null)).toEqual({ kind: "text", text: "正在检查…", tone: "muted" });
    expect(cardFoot("local", status())).toEqual({ kind: "text", text: "已就绪", tone: "muted" });
    expect(cardFoot("local", status({ local: { ok: false, detail: "Docker 没有运行" } }))).toEqual({ kind: "text", text: "Docker 没有运行", tone: "danger", action: "recheck" });
    expect(cardFoot("local", status({ local: { ok: false, detail: "没有安装 Docker" } }))).toMatchObject({ text: "没有安装 Docker", action: "recheck" });
  });

  it("云端：没连接是「连接」，连好是遮盖过的 Key 加管理，组件不可用是红字", () => {
    expect(cardFoot("modal", null)).toEqual({ kind: "connect" });
    expect(cardFoot("modal", status())).toEqual({ kind: "connect" });
    expect(cardFoot("modal", status({ modal: ready }))).toEqual({ kind: "text", text: "ak-F…0000", tone: "muted", mono: true, action: "manage" });
    expect(cardFoot("daytona", status({ daytona: { connected: true, label: "dtn_…0000", component: "missing" } }))).toEqual({ kind: "text", text: "缺少 Daytona 组件", tone: "danger", action: "manage" });
    expect(cardFoot("modal", status({ modal: { connected: true, label: "ak-F…0000", component: "failed", componentError: "x" } }))).toMatchObject({ text: "缺少 Modal 组件", tone: "danger" });
    expect(cardFoot("modal", status({ modal: { connected: false, component: "installing" } }))).toEqual({ kind: "connect" });
  });
});

describe("cardAction", () => {
  it("本机直接选中；云端连好且组件可用才选中，其它打开连接弹窗", () => {
    expect(cardAction("local", null)).toBe("select");
    expect(cardAction("local", status({ local: { ok: false, detail: "Docker 没有运行" } }))).toBe("select");
    expect(cardAction("modal", status())).toBe("open-dialog");
    expect(cardAction("modal", null)).toBe("open-dialog");
    expect(cardAction("modal", status({ modal: ready }))).toBe("select");
    expect(cardAction("daytona", status({ daytona: { connected: true, label: "x", component: "failed" } }))).toBe("open-dialog");
    expect(cardAction("daytona", status({ daytona: { connected: true, label: "x", component: "installing" } }))).toBe("open-dialog");
  });
});

describe("connectInput", () => {
  it("Modal：留空的字段不带，去掉前后空白", () => {
    expect(connectInput("modal", { tokenId: " ak-FAKE-1 ", tokenSecret: "as-FAKE-1" })).toEqual({ provider: "modal", tokenId: "ak-FAKE-1", tokenSecret: "as-FAKE-1" });
    expect(connectInput("modal", { tokenId: "  ", tokenSecret: "" })).toEqual({ provider: "modal" });
  });

  it("Daytona：地址没改不带，改了带新的，清空传空字符串", () => {
    expect(connectInput("daytona", { apiKey: "dtn_FAKE-1" })).toEqual({ provider: "daytona", apiKey: "dtn_FAKE-1" });
    expect(connectInput("daytona", { apiKey: "dtn_FAKE-1", apiUrl: "" })).toEqual({ provider: "daytona", apiKey: "dtn_FAKE-1" });
    expect(connectInput("daytona", { apiUrl: "https://example.test/api" }, "https://example.test/api")).toEqual({ provider: "daytona" });
    expect(connectInput("daytona", { apiUrl: "https://other.test/api" }, "https://example.test/api")).toEqual({ provider: "daytona", apiUrl: "https://other.test/api" });
    expect(connectInput("daytona", { apiUrl: "  " }, "https://example.test/api")).toEqual({ provider: "daytona", apiUrl: "" });
  });
});

describe("connectReady", () => {
  it("Modal 两个值都要填；Daytona 没连过要填 Key，连过只改地址也行", () => {
    expect(connectReady("modal", { tokenId: "a" }, false)).toBe(false);
    expect(connectReady("modal", { tokenId: "a", tokenSecret: "b" }, true)).toBe(true);
    expect(connectReady("daytona", {}, false)).toBe(false);
    expect(connectReady("daytona", { apiKey: "k" }, false)).toBe(true);
    expect(connectReady("daytona", {}, true, "https://a.test")).toBe(false);
    expect(connectReady("daytona", { apiUrl: "https://b.test" }, true, "https://a.test")).toBe(true);
  });
});

describe("parseDataset", () => {
  it("路径当本机目录，其余当登记表里的名字", () => {
    expect(parseDataset(" terminal-bench-sample@2.0 ")).toEqual({ kind: "registry", name: "terminal-bench-sample@2.0" });
    expect(parseDataset("/data/tasks")).toEqual({ kind: "directory", path: "/data/tasks" });
    expect(parseDataset("~/tasks")).toEqual({ kind: "directory", path: "~/tasks" });
  });
});

describe("connectProblem", () => {
  it("Daytona 的地址不是 http(s) 开头：返回提示", () => {
    expect(connectProblem({ provider: "daytona", apiUrl: "ftp://x" })).toBe("API 地址要以 http:// 或 https:// 开头。");
    expect(connectProblem({ provider: "daytona", apiUrl: "  ftp://x  " })).toBe("API 地址要以 http:// 或 https:// 开头。");
  });

  it("合法地址、空地址、没带地址、Modal 都没有问题", () => {
    expect(connectProblem({ provider: "daytona", apiUrl: "https://x" })).toBeUndefined();
    expect(connectProblem({ provider: "daytona", apiUrl: "HTTPS://x" })).toBeUndefined();
    expect(connectProblem({ provider: "daytona", apiUrl: "" })).toBeUndefined();
    expect(connectProblem({ provider: "daytona", apiKey: "dtn_fake_000000000" })).toBeUndefined();
    expect(connectProblem({ provider: "modal", tokenId: "ak-FAKE", tokenSecret: "as-FAKE" })).toBeUndefined();
  });
});
