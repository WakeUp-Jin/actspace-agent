import { describe, expect, it } from "vitest";
import { toolPreview } from "../sessions/tool-card.js";

// 对话里 send_file 的一行：「发文件 〈文件名〉 → 电脑 / 服务器名 · 大小」。
function title(args: Record<string, unknown>, options: { readonly phase?: "running" | "finished"; readonly size?: number; readonly names?: Record<string, string> } = {}): string | undefined {
  const data = { status: "completed", ...(options.size === undefined ? {} : { detail: [{ label: "result", value: { size: options.size } }] }) } as never;
  const preview = toolPreview("send_file", undefined, data, { args } as never, undefined, "s", "run", options.phase ?? "finished", undefined, undefined, undefined, id => options.names?.[id]);
  return preview.kind === "generic" ? preview.title : undefined;
}

describe("send_file row title", () => {
  it("server member to the computer: no `to`, file name is the last path segment", () => {
    expect(title({ path: "out/report.pdf" }, { size: 2048 })).toBe("发文件 report.pdf → 电脑 · 2 KB");
    expect(title({ path: "C:\\work\\a.txt" }, { size: 512 })).toBe("发文件 a.txt → 电脑 · 512 B");
    expect(title({ path: "big.zip" }, { size: 5 * 1024 * 1024 })).toBe("发文件 big.zip → 电脑 · 5.0 MB");
  });

  it("coordinator to a server member: name or id", () => {
    expect(title({ path: "docs/a.md", to: "ubuntu-dev" }, { size: 1536 })).toBe("发文件 a.md → ubuntu-dev · 2 KB");
    expect(title({ path: "docs/a.md", to: "agt_srv_1" })).toBe("发文件 a.md → agt_srv_1");
    expect(title({ path: "docs/a.md", to: "agt_srv_1" }, { names: { agt_srv_1: "EV2" } })).toBe("发文件 a.md → EV2");
  });

  it("leaves out the size when the result has none or the call is still running", () => {
    expect(title({ path: "a.md" })).toBe("发文件 a.md → 电脑");
    expect(title({ path: "a.md" }, { phase: "running", size: 10 })).toBe("发文件 a.md → 电脑");
  });
});
