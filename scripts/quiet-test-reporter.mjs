// node:test 的精简 reporter：通过的用例不出声，只写失败的用例和一行汇总。
// 用法：node --test --test-reporter=./scripts/quiet-test-reporter.mjs <文件…>；`pnpm test` 默认用它。
// 默认的 TAP 每个通过的用例占 6 行，scripts/test 跑一遍是近 3000 行，读测试结果的 Agent 要为这些行付 token。
import { relative, resolve } from "node:path";

const COUNTS = /^(tests|pass|fail|cancelled|skipped|todo|duration_ms) (\S+)$/;
const ERROR_LINES = 30;
const OUTPUT_LINES = 20;

function errorText(error) {
  const cause = error?.cause ?? error;
  const text = typeof cause === "string" ? cause : cause?.stack ?? cause?.message ?? String(cause);
  // 栈里只留仓库里的帧：node 内部和依赖里的帧对定位没有帮助。
  const lines = text.split("\n").filter((line) => !/^\s+at .*\(?node:/.test(line) && !/^\s+at .*node_modules/.test(line));
  return lines.length > ERROR_LINES ? [...lines.slice(0, ERROR_LINES), `…（省略 ${lines.length - ERROR_LINES} 行）`] : lines;
}

export default async function* quietReporter(source) {
  const cwd = process.cwd();
  const counts = {};
  const output = new Map();
  const failedFiles = new Set();

  for await (const { type, data } of source) {
    // 输出事件里的文件是命令行上写的样子，失败事件里是绝对路径；统一成绝对路径才对得上。
    const file = data.file ? resolve(cwd, data.file) : null;
    if (file && (type === "test:stdout" || type === "test:stderr" || type === "test:diagnostic")) {
      const lines = output.get(file) ?? [];
      lines.push(...String(data.message).split("\n").filter((line) => line.trim() !== ""));
      output.set(file, lines.slice(-OUTPUT_LINES));
    } else if (type === "test:diagnostic") {
      const match = COUNTS.exec(data.message);
      if (match) counts[match[1]] = Number(match[2]);
    } else if (type === "test:fail" && data.details?.error?.failureType !== "subtestsFailed") {
      if (file) failedFiles.add(file);
      const where = file ? `（${relative(cwd, file)}${data.line ? `:${data.line}` : ""}）` : "";
      yield `✗ ${data.name}${where}\n${errorText(data.details?.error).map((line) => `  ${line}`).join("\n")}\n`;
    }
  }

  // 进程级测试失败时，原因常在被测进程的输出里，所以失败文件的最后几行输出一起给。
  for (const file of failedFiles) {
    const lines = output.get(file);
    if (lines?.length) yield `\n${relative(cwd, file)} 最后的输出：\n${lines.map((line) => `  ${line}`).join("\n")}\n`;
  }
  const failed = (counts.fail ?? 0) + (counts.cancelled ?? 0);
  const skipped = (counts.skipped ?? 0) + (counts.todo ?? 0);
  yield `${failed > 0 ? "\n" : ""}node:test：${counts.tests ?? 0} 个用例，${counts.pass ?? 0} 通过，${failed} 失败${skipped > 0 ? `，${skipped} 跳过` : ""}，${Math.round((counts.duration_ms ?? 0) / 1000)} s\n`;
  if (failedFiles.size > 0) yield `失败的文件：${[...failedFiles].map((file) => relative(cwd, file)).sort().join(" ")}\n`;
}
