import type { ContextTextGetter, ContextTextVariables } from "@actspace/shared";

/**
 * 仓库层返回给模型的固定文字：改了还被别的 Agent 启用的插件包时的拒绝说明。
 * 这里只放默认文字；登记到 `context.texts` 的是 plugin-manager（`registerPluginEditNoticeTexts`），id 是 `message/plugin-edit/<名字>`。
 */
export const SHARED_PACKAGE_TEXTS = [
  [
    "shared-package-message",
    "插件包 {{name}} 还被别的 Agent 启用（{{others}}），这次修改改了它，别的 Agent 的下一轮也会跟着变。",
    ["name", "others"],
  ],
  [
    "shared-package-judgement",
    "一个 Agent 的修改只能影响它自己。插件包是公共的，改它之前要先复制成这个 Agent 自己的一份。",
    [],
  ],
  [
    "shared-package-next-step",
    '把这次的修改放进一个新包：用 plugin_edit_start 在同一个修改名上再调用一次，copy 写 ["bundle:{{name}}"]，bundle 写新包名（例如 {{name}}-mine）。Host 会把 {{name}} 现在的内容连同你已经做的改动复制成新包，把 {{name}} 还原成别人在用的样子，并把你的 harness.yml 从 {{name}} 换成新包。然后再提交。',
    ["name"],
  ],
] as const;
export type SharedPackageTextName = (typeof SHARED_PACKAGE_TEXTS)[number][0];

/** 有登记表就用登记表，没有（单独当库用、单元测试）就用上面的默认文字。 */
export function sharedPackageText(
  name: SharedPackageTextName,
  variables: ContextTextVariables = {},
  getText?: ContextTextGetter,
): string {
  const id = `message/plugin-edit/${name}`;
  if (getText) return getText(id, variables);
  const row = SHARED_PACKAGE_TEXTS.find((item) => item[0] === name)!;
  return row[1].replace(/\{\{(\w+)\}\}/g, (_match, key: string) =>
    Object.hasOwn(variables, key) ? String(variables[key]) : "",
  );
}
