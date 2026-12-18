import { describe, expect, it } from "vitest";
import { PROVIDER_ENV_NAMES, providerEnv } from "../providers.js";

const modal = { tokenId: "ak-FAKE-0000000000", tokenSecret: "as-FAKE" };
const daytona = { apiKey: "dtn_fake_000000000" };

describe("云端固定信息", () => {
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
});
