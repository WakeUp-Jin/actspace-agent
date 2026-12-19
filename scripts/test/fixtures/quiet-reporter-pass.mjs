// scripts/test/run-tests.test.mjs 用：一个通过、一个跳过，外加一行不该出现在精简输出里的打印。
import test from "node:test";

console.log("noise from a passing file");
test("fine", () => {});
test("later", { skip: true }, () => {});
