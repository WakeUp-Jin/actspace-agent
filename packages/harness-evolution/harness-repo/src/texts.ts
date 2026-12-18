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
    "这次修改直接改动了公共插件包。",
    [],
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
