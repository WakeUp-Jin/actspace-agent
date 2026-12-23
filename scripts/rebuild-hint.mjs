// check:packages 里有三步读的是构建产物（各包的 dist），不是源码：
// check-plugin-catalog、generate-plugin-loader --check、generate-actspace-docs --check。
// 构建产物缺了，或者比源码旧（改过源码、切过分支、拉过新提交之后没重新构建），它们比的是旧产物和新源码，
// 报出来的却像是清单或生成文件本身有问题。这里的几句话让它们失败时把「先重新构建」说出来。
// check:docs 里的 check-package-readmes 不在此列：它读源码里的插件清单（plugin-catalog-source.mjs）。
import { existsSync } from "node:fs";
import { join } from "node:path";

export const REBUILD_HINT = "这项检查读的是构建产物（各包的 dist），不是源码。改过源码、切过分支或拉过新提交之后还没重新构建的话，先跑 pnpm build:deps，再重跑这项检查。";

/** 生成文件的 `--check` 没过时用。先重新构建，再重新生成：拿旧产物重新生成，旧内容会盖掉检出里的新内容。 */
export function regenerateHint(command) {
  return `${REBUILD_HINT}\n重新构建之后还过期，再运行 \`${command}\`。顺序不能反：用旧的构建产物重新生成，写进去的是旧内容。`;
}

/** `files` 相对 `root`。都在就返回 undefined，有缺的返回一句说明。 */
export function missingBuildOutput(root, files) {
  const missing = files.filter((file) => !existsSync(join(root, file)));
  return missing.length > 0 ? `找不到构建产物 ${missing.join("、")}：先跑 pnpm build:deps。` : undefined;
}

/** 命令行入口用：构建产物缺了，只打印这一句并以 1 退出，不带调用栈。 */
export function exitIfBuildMissing(root, files) {
  const message = missingBuildOutput(root, files);
  if (message === undefined) return;
  console.error(message);
  process.exit(1);
}
