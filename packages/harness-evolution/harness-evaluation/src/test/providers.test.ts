import { describe, expect, it } from "vitest";
import { harborPython, installArguments, PROVIDER_ENV_NAMES, providerEnv } from "../providers.js";

const modal = { tokenId: "ak-FAKE-0000000000", tokenSecret: "as-FAKE" };
const daytona = { apiKey: "dtn_fake_000000000" };

describe("云端固定信息", () => {
  it("安装参数：只 Modal、只 Daytona、两家一起，顺序固定并去重", () => {
    expect(installArguments("0.20.0", ["modal"])).toEqual(["tool", "install", "--force", "harbor[modal]==0.20.0", "--with", "modal[api-proxy-support]"]);
    expect(installArguments("0.20.0", ["daytona"])).toEqual(["tool", "install", "--force", "harbor[daytona]==0.20.0", "--with", "daytona<2"]);
    const both = ["tool", "install", "--force", "harbor[modal,daytona]==0.20.0", "--with", "modal[api-proxy-support]", "--with", "daytona<2"];
    expect(installArguments("0.20.0", ["modal", "daytona"])).toEqual(both);
    expect(installArguments("0.20.0", ["daytona", "modal", "daytona"])).toEqual(both);
  });

  it("按选中的环境写变量，没有登录信息时为空，密钥清单不含地址", () => {
    expect(providerEnv("local", { modal, daytona })).toEqual({ env: {}, secrets: [] });
    expect(providerEnv("modal", {})).toEqual({ env: {}, secrets: [] });
    expect(providerEnv("daytona", { modal })).toEqual({ env: {}, secrets: [] });
    expect(providerEnv("modal", { modal, daytona })).toEqual({ env: { MODAL_TOKEN_ID: modal.tokenId, MODAL_TOKEN_SECRET: modal.tokenSecret }, secrets: [modal.tokenId, modal.tokenSecret] });
    expect(providerEnv("daytona", { daytona })).toEqual({ env: { DAYTONA_API_KEY: daytona.apiKey }, secrets: [daytona.apiKey] });
    const withUrl = providerEnv("daytona", { daytona: { ...daytona, apiUrl: "https://daytona.example/api" } });
    expect(withUrl.env).toEqual({ DAYTONA_API_KEY: daytona.apiKey, DAYTONA_API_URL: "https://daytona.example/api" });
    expect(withUrl.secrets).toEqual([daytona.apiKey]);
  });

  it("要清掉的变量名是约定里的七个", () => {
    expect([...PROVIDER_ENV_NAMES].sort()).toEqual(["DAYTONA_API_KEY", "DAYTONA_API_URL", "DAYTONA_JWT_TOKEN", "DAYTONA_ORGANIZATION_ID", "DAYTONA_SERVER_URL", "MODAL_TOKEN_ID", "MODAL_TOKEN_SECRET"]);
  });

  it("harborPython 返回三个参数，代码单独作为最后一个", () => {
    const args = harborPython("print(1)");
    expect(args).toHaveLength(3);
    expect(args[0]).toBe("-c");
    expect(args[2]).toBe("print(1)");
    expect(args[1]).toContain("os.execv");
  });
});
