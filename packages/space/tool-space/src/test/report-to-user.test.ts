import { describe, expect, it, vi } from "vitest";
import { headers, output, setup } from "./helpers.js";

// 工具现在关着（`REPORT_TO_USER_ENABLED`）；这里打开开关，保证留着的实现随时能恢复。
vi.mock("../gate.js", async (original) => ({ ...(await original<typeof import("../gate.js")>()), REPORT_TO_USER_ENABLED: true }));

describe("report_to_user when switched on", () => {
  it("report_to_user only records the call: no delivery, no board write; blank text and archived Spaces are refused", async () => {
    const f = setup(headers);
    const result = await f.call("report_to_user", { text: "## 结论\n做完了" }, "lead");
    expect(result.status).toBe("completed");
    expect(output(result)).toEqual({ reported: true });
    expect(f.spaces.deliver).not.toHaveBeenCalled();
    expect(f.board.tasks).toEqual([]);
    for (const text of ["", " \n\t"])
      expect(await f.call("report_to_user", { text }, "lead")).toMatchObject({
        status: "failed",
        failure: { code: "INVALID_ARGUMENT" },
      });
    f.infos.lead = { ...f.infos.lead!, archived: true };
    expect(await f.call("report_to_user", { text: "hi" }, "lead")).toMatchObject({
      status: "failed",
      failure: { code: "ARCHIVED" },
    });
    await f.dispose();
  });
  it("rejects a Worker", async () => {
    const f = setup(headers);
    expect(await f.call("report_to_user", { text: "done" }, "member")).toMatchObject({
      status: "failed",
      failure: { code: "BOARD_PERMISSION_DENIED" },
    });
    await f.dispose();
  });
});
