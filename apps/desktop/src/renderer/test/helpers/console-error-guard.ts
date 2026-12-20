import { format } from "node:util";

const MAX_LISTED = 8;

/**
 * 让用例里没预期到的 `console.error` 算失败：React 的警告（包括「not wrapped in act」）、
 * 渲染时抛出的错误、产品代码自己打的错误日志。`setup.ts` 在每个用例前后各调一次 `start` / `finish`。
 *
 * 照常打印，只是另外记一笔；用例预期会有的报错，用
 * `vi.spyOn(console, "error").mockImplementation(() => {})` 接住再断言，接住的不记。
 */
export function createConsoleErrorGuard(target: Pick<Console, "error"> = console) {
  const print = target.error;
  let logged: string[] = [];
  const record = (...args: unknown[]) => {
    logged.push(format(...args));
    print.apply(target, args);
  };

  return {
    /** 用例开始。上一个用例留下没还原的 spy 也在这里换掉。 */
    start(): void {
      logged = [];
      target.error = record;
    },
    /** 用例结束：这期间有没接住的 console.error 就抛错。 */
    finish(): void {
      if (logged.length > 0) throw new Error(describeUnexpected(logged));
    },
  };
}

function describeUnexpected(messages: readonly string[]): string {
  // React 的警告后面跟着几十行组件栈，第一行就够认出是哪一条；完整内容已经打印在这个用例的 stderr 里。
  const counts = new Map<string, number>();
  for (const message of messages) {
    const firstLine = message.split("\n", 1)[0] ?? "";
    counts.set(firstLine, (counts.get(firstLine) ?? 0) + 1);
  }
  const lines = [...counts].slice(0, MAX_LISTED).map(([firstLine, count]) => `  ${count} 次  ${firstLine}`);
  if (counts.size > MAX_LISTED) lines.push(`  ……另有 ${counts.size - MAX_LISTED} 种`);
  lines.push("不该出现的，修掉原因；测的就是这条报错时，用 vi.spyOn(console, \"error\").mockImplementation(() => {}) 接住并断言。");
  if (messages.some((message) => message.includes("not wrapped in act"))) {
    lines.push("「not wrapped in act」的修法见 docs/design-docs/frontend/front-preload-bridge与mock规范.md §8。");
  }
  return [`这个用例里有 ${messages.length} 次没预期到的 console.error：`, ...lines].join("\n");
}
