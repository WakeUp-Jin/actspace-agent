import { expect, it } from "vitest";
import { runCommand } from "../process.js";

it.each(["stdout", "stderr"])("decodes Chinese %s across split UTF-8 chunks", async stream => {
  const script = `
    const bytes = Buffer.from("评估已完成\\n");
    const output = process.${stream};
    output.write(bytes.subarray(0, 2));
    setTimeout(() => output.write(bytes.subarray(2)), 50);
  `;
  const result = await runCommand(process.execPath, ["-e", script], { env: process.env });
  expect(result).toEqual({ code: 0, stdout: "评估已完成\n" });
});
