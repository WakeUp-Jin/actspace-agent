## [2027-01-01 13:00] | Task: 修复桌面端两项跨年测试失败

### 🤖 Execution Context

- **Agent ID**: `前端测试开发 (agt_608a8036-ebe2-44d5-9dcb-51ad768b7091)`
- **Base Model**: `GPT-6.3 Astra`
- **Runtime**: `ActSpace`

### 📥 User Query

> 2027-01-01 的桌面端测试分片唯二失败与基线复现一致，追加修复到 PR #298 的原分支：① Harness 统计页压缩记录的默认排序断言依赖了没有年份的显示文本；② 已归档 Space 的时间行测试把日期固定在 2026 年，2027 年运行时实际正确显示了年份却被判失败。只改必要测试与 history，不改业务、CSS、发布记录、CI 脚本或阈值，不弱化、不跳过测试。

### 🛠 Changes Overview

**Scope:** `apps/desktop` renderer 的两份测试（不改产品代码）

- **压缩记录排序测试**：`harness-stats-page.test.tsx` 的「明细 5 个 tab：默认排序与点表头切换」改为注入一组确定性的跨年压缩记录（2026-12-30 至 2027-01-01，本地时间生成），默认时间倒序断言四行完整顺序、首行和按钮切换后的升序顺序；其余 tab 的默认排序和表头切换断言保持原样。
- **已归档 Space 时间行测试**：`space-panel-stats.test.tsx` 用 `vi.useFakeTimers({ toFake: ["Date"] })` 固定测试时钟，分别覆盖当年（2026-12-06 查看 2026-12-04 创建、2026-12-05 归档）省略年份和往年（2027-01-01 查看同一日期）完整显示年份；每条用例在 `finally` 里调用 `vi.useRealTimers()`，避免时钟泄漏。

### 🧠 Design Intent (Why)

- 产品里压缩记录按记录的 ISO 时间排序，表格只显示 `MM-DD HH:mm`，没有年份。原测试拿显示文本按字典序倒排来推断时间顺序，跨年后 `12-31` 的字符串自然排在 `01-01` 前面，但真实时间顺序相反；改成固定跨年记录直接按稳定的时间先后断言，既消除了日期依赖，也比原来多覆盖了升序切换和首行断言。
- `sinceLine` 按当前年份决定是否显示年份。原测试的日期固定为 2026 年、隐含假设当前仍是 2026 年；用本地时区的本地日期构造时间并控制 `Date` 时钟，测试结果不再依赖运行当天的真实日期，也不会因 UTC / Asia/Shanghai 的日期换算漂移。只伪造 `Date` 不影响 Testing Library 的异步等待。

### 验证

- **旧失败复现**：修复前跑两份测试，2 个文件各 1 条失败（共 2 failed / 30 passed），失败位置和原因与 2027-01-01 的 CI 失败日志一致。
- **修复后**：两份测试 33 passed；`TZ=UTC` 与 `TZ=Asia/Shanghai` 分别各跑一遍均 33 passed。
- **分片回归**：`pnpm --filter @actspace/desktop exec vitest run --shard=3/3` 通过（131 passed、1 skipped 文件；1712 passed、4 skipped 用例）。
- **桌面端全部测试**：`pnpm test @actspace/desktop` 通过（55 秒）；`pnpm --filter @actspace/desktop typecheck` 通过。
- **仓库检查**：`pnpm lint` 通过（4253 files）；`npm run ci` 通过。
- **`pnpm test:changed`**：最终通过（16 个单元、用时 2 分 30 秒）。首跑时 worktree 没有 `apps/desktop/dist-electron` 构建产物，两个进程级脚本测试缺模块；同时 14 个无关重型 renderer 用例在并发负载下撞 5000ms 默认超时。单独跑 `pnpm test @actspace/desktop` 全部通过；补跑 `pnpm --filter @actspace/desktop run build:electron` 后再次运行 `pnpm test:changed` 全部通过，未改任何脚本、配置或阈值。

### Unverified & Leftovers（未验证与遗留）

- **未验证**：没有在真实 Electron 窗口做视觉或交互验收；本次只改测试，未改动产品代码，预期行为不变。没有跑仓库全量 `pnpm test`（`pnpm test:changed` 只覆盖改动的包、相关脚本测试和静态检查）。
- **遗留**：无。

### 📁 Files Modified

- `apps/desktop/src/renderer/test/harness-stats-page.test.tsx`
- `apps/desktop/src/renderer/test/space-panel-stats.test.tsx`
- `docs/histories/2027-01/20270101-1300-fix-cross-year-desktop-tests.md`
