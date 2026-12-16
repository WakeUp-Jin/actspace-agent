import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";

it.each(["V2-02-评估-用Harbor对比两个版本", "评估-V2-框架"])("%s 按已接入的分支申请和试合流程说明评估", async name => {
  const path = new URL(`../../../../../docs/design-docs/自进化的方案设计/${name}.md`, import.meta.url);
  const text = await readFile(path, "utf8");
  expect(text).toMatch(/工程师[^。\n]*提交/);
  expect(text).toMatch(/底座[^。\n]*试合[^。\n]*检查[^。\n]*构建/);
  expect(text).toContain("agentId");
  expect(text).not.toMatch(/Host 做提交|提交 → 同步|重新同步后|待接入|还要把 Agent 编号传给/);
});
