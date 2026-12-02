import { expect, it } from "vitest";
import { evaluationEnvironment } from "../environment.js";

it("Harbor 使用 HTTP 代理，模型连接只进入环境，容器回环地址重新定位", () => {
  const model = { model: "m", provider: "custom", api: "anthropic-messages" as const, baseUrl: "https://example.invalid", apiKey: "secret", authScheme: "bearer" as const, proxyUrl: "http://127.0.0.1:7897" };
  const result = evaluationEnvironment({ http_proxy: "http://127.0.0.1:7897", all_proxy: "socks5://127.0.0.1:7897" }, model);
  expect(result.env.all_proxy).toBe("http://127.0.0.1:7897");
  expect(result.env.LLM_AUTH_SCHEME).toBe("bearer");
  expect(result.env.CUSTOM_API_KEY).toBe("secret");
  expect(result.env.LLM_PROXY_URL).toBe("http://host.docker.internal:7897");
  expect(evaluationEnvironment({}, { ...model, proxyUrl: "https://proxy.example:7897" }, "cloud").env.LLM_PROXY_URL).toBe("https://proxy.example:7897");
  expect(evaluationEnvironment({ all_proxy: "socks5://localhost:1" }).env.all_proxy).toBeUndefined();
});
