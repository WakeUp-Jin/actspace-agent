import { describe, expect, it } from "vitest";
import { manifest } from "../manifest.js";
import { HARNESS_EVALUATION_SERVICE_ID, MODEL_CONNECTION_HOST_PORT_ID } from "../types.js";

describe("Harness 评估插件", () => {
  it("声明评估服务、现有数据目录端口和可选模型连接", () => {
    expect(manifest.behaviors[0]?.provides).toContain(HARNESS_EVALUATION_SERVICE_ID);
    expect(manifest.behaviors[0]?.injects).toContain("actspace.host.session");
    expect(manifest.behaviors[0]?.optionalInjects).toContain(MODEL_CONNECTION_HOST_PORT_ID);
  });
});
