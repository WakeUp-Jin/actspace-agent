import { describe, expect, it } from "vitest";
import type { EvaluationEnvironmentStatus, EvaluationProviderStatus } from "@actspace/shared";
import { environmentAction, environmentFoot, connectInput, connectProblem, connectReady, harborRow, parseDataset, proxyProblem } from "../components/settings/evolution/evolution-settings-model";

const none: EvaluationProviderStatus = { connected: false };
const ready: EvaluationProviderStatus = { connected: true, label: "ak-F…0000" };

function status(overrides: Partial<EvaluationEnvironmentStatus> = {}): EvaluationEnvironmentStatus {
  return { harbor: { state: "installed", version: "0.20.0" }, local: { ok: true }, modal: none, daytona: none, ...overrides };
}

describe("harborRow", () => {
  it("七种状态各是什么", () => {
    expect(harborRow(undefined)).toEqual({ text: "正在检查…", tone: "muted", busy: false });
    expect(harborRow({ state: "missing" })).toEqual({ action: "install", busy: false });
    expect(harborRow({ state: "installing" })).toEqual({ busy: true });
    expect(harborRow({ state: "installed", version: "0.20.0" })).toEqual({ text: "已安装 0.20.0", tone: "muted", busy: false });
    expect(harborRow({ state: "outdated" })).toEqual({ action: "update", busy: false });
    expect(harborRow({ state: "failed", error: "boom" })).toEqual({ action: "reinstall", busy: false, error: "boom" });
    expect(harborRow({ state: "failed" })).toEqual({ action: "reinstall", busy: false });
    expect(harborRow({ state: "unavailable" })).toEqual({ text: "不可用", tone: "faint", busy: false });
  });
});

describe("proxyProblem", () => {
  it("留空没有问题；http(s) 开头（不分大小写）没有问题；其它给出一句话", () => {
    expect(proxyProblem("")).toBeUndefined();
    expect(proxyProblem("   ")).toBeUndefined();
    expect(proxyProblem("http://127.0.0.1:7890")).toBeUndefined();
    expect(proxyProblem("  HTTPS://proxy.local  ")).toBeUndefined();
    expect(proxyProblem("ftp://x")).toBe("代理地址要以 http:// 或 https:// 开头。");
    expect(proxyProblem("127.0.0.1:7890")).toBe("代理地址要以 http:// 或 https:// 开头。");
  });
});

describe("environmentFoot", () => {
  it("本机 Docker：还没拿到状态、已就绪、没运行", () => {
    expect(environmentFoot("local", null)).toEqual({ kind: "text", text: "正在检查…", tone: "muted" });
    expect(environmentFoot("local", status())).toEqual({ kind: "text", text: "已就绪", tone: "muted" });
    expect(environmentFoot("local", status({ local: { ok: false, detail: "Docker 没有运行" } }))).toEqual({ kind: "text", text: "Docker 没有运行", tone: "danger", action: "recheck" });
    expect(environmentFoot("local", status({ local: { ok: false, detail: "没有安装 Docker" } }))).toMatchObject({ text: "没有安装 Docker", action: "recheck" });
  });

  it("云端：没连接是「连接」（Harbor 没装好时不可用），连好是遮盖过的 Key 加管理", () => {
    expect(environmentFoot("modal", null)).toEqual({ kind: "connect", disabled: true });
    expect(environmentFoot("modal", status())).toEqual({ kind: "connect", disabled: false });
    for (const state of ["missing", "installing", "outdated", "failed", "unavailable"] as const) {
      expect(environmentFoot("daytona", status({ harbor: { state } }))).toEqual({ kind: "connect", disabled: true });
    }
    expect(environmentFoot("modal", status({ modal: ready }))).toEqual({ kind: "text", text: "ak-F…0000", tone: "muted", mono: true, action: "manage" });
    expect(environmentFoot("modal", status({ harbor: { state: "missing" }, modal: ready }))).toMatchObject({ action: "manage" });
  });
});

describe("environmentAction", () => {
  it("本机和已连接的云端选中；没连接的云端 Harbor 装好才打开弹窗，否则不响应", () => {
    expect(environmentAction("local", null)).toBe("select");
    expect(environmentAction("local", status({ local: { ok: false, detail: "Docker 没有运行" } }))).toBe("select");
    expect(environmentAction("modal", status())).toBe("open-dialog");
    expect(environmentAction("modal", null)).toBe("none");
    expect(environmentAction("modal", status({ harbor: { state: "missing" } }))).toBe("none");
    expect(environmentAction("daytona", status({ harbor: { state: "installing" } }))).toBe("none");
    expect(environmentAction("modal", status({ modal: ready }))).toBe("select");
    expect(environmentAction("daytona", status({ harbor: { state: "failed" }, daytona: { connected: true, label: "x" } }))).toBe("select");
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
