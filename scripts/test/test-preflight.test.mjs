import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { preflightPlan, execute } from "../test-preflight.mjs";

const plan = (...files) => preflightPlan(files, "darwin", "arm64");
const ui = "apps/desktop/src/renderer/components/";
test("普通文档只做基础检查，官网与生成矩阵的输入不能当成普通文档", () => {
  assert.deepEqual(plan("docs/histories/2027-01/hi.md").commands, ["npm run ci"]);
  assert.ok(plan("docs/roadmap.md").commands.includes("pnpm build:site"));
  assert.ok(plan("docs/design-docs/agent-plugin-runtime/agent-contract-matrix.generated.md").commands.some(c => c.includes("gen:contract-matrix")));
  assert.deepEqual(plan().commands, []);
});

test("复用改动测试，Space、会话和关键样式选择存在的脚本且去重", () => {
  const p = plan(ui + "space/SpaceRightPanel.tsx", ui + "right-panel/AddPanelMenu.tsx", ui + "conversation/view.tsx");
  for (const name of ["test:changed", "test:member-settings-layout", "test:space-panel-tab-layout", "test:conversation-scroll"]) {
    assert.equal(p.commands.filter(c => c.endsWith(name)).length, 1);
  }
  assert.ok(p.pending.some(s => s.includes("截图")));
  const desktop = JSON.parse(readFileSync("apps/desktop/package.json")).scripts;
  const linux = preflightPlan(["apps/desktop/src/renderer/styles/electron.css"], "linux", "x64");
  for (const name of Object.keys(desktop).filter(name => name.startsWith("test:"))) {
    assert.ok(linux.commands.some(c => c.endsWith(name)), name);
  }
});

test("主进程先构建，按平台区分测量和比对；普通包不跑浏览器", () => {
  const p = plan("apps/desktop/src/main/index.ts");
  assert.ok(p.commands.indexOf("pnpm build:deps") < p.commands.indexOf("pnpm test:changed"));
  assert.ok(p.commands.some(c => c.endsWith("build:app")));
  assert.ok(p.commands.some(c => c.endsWith("--desktop-main")));
  assert.ok(p.pending.some(s => s.includes("预算")));
  assert.ok(plan("packages/external-engine/engine-driver/src/detect.ts").pending.some(s => s.includes("Windows")));
  assert.ok(!plan("packages/other/foo/src/a.ts").commands.some(c => c.includes("layout")));
});

test("构建失败就停止消费产物，独立测试失败继续执行并保留退出码", async () => {
  const p = plan(ui + "space/SpaceRightPanel.tsx");
  for (const failure of ["pnpm build:deps", "pnpm test:changed"]) {
    const seen = [];
    const code = await execute(p, async command => { seen.push(command); return Number(command === failure); });
    assert.equal(code, 1);
    assert.equal(seen.includes(p.commands.at(-1)), failure === "pnpm test:changed");
  }
});
