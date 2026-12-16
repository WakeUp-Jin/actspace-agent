// `pnpm test`：每一段都跑完再汇总，有一段失败就以 1 退出。
// 原来是 `pnpm test:scripts && pnpm -r --if-present test`：脚本测试失败时各包测试不跑，一个包失败时其余的包不跑，
// 一轮只能看到第一个失败，改完一处要把整套重跑一遍才知道下一处。
// 不用 `pnpm run --sequential --no-bail "/正则/"` 串这两段：pnpm 10.33 下它会把每一段都跑完，但有段失败时仍以 0 退出。
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { runSteps } from "./run-steps.mjs";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

export function testSteps(platform) {
  const scripts = { name: "仓库脚本与进程级测试", command: "pnpm test:scripts" };
  if (platform !== "win32") return [scripts, { name: "各包测试", command: "pnpm -r --no-bail --if-present test" }];
  // Windows 上依次跑包和测试文件，给真实 Git / PowerShell 进程留出时间。保留各包 test 中的构建步骤。
  // 用 --filter 时 pnpm 会选中根包，须显式排除，避免递归。宣传片使用 node:test，不接受 Vitest 参数。
  return [
    scripts,
    { name: "各包 Vitest 测试", command: 'pnpm -r --filter "!actspace" --filter "!@actspace/promo-video" --workspace-concurrency=1 --no-bail --if-present run test --maxWorkers=1 --testTimeout=90000 --hookTimeout=120000' },
    { name: "宣传片测试", command: "pnpm --filter @actspace/promo-video --fail-if-no-match test" },
  ];
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.exitCode = await runSteps(testSteps(process.platform), { cwd: repoRoot });
}
