import type { CordisContext } from "@actspace/cordis-adapter";
import { publish, type ContextAgentRole } from "@actspace/context-assembly";
import type { Context, ContextSource } from "@actspace/context-engine";

export type { Context, ContextAgentRole };

export type ContextSourceInput = {
  /** 这个来源的名字，同一个 Harness 里不能重复。清单要在 `contributions.services` 里声明 `context.source.<kind>`。 */
  readonly kind: string;
  /** 来源的归属，写插件的 id（例如 `custom.my-bundle.notes`）。 */
  readonly owner: string;
  /** 哪些 Agent 会收到，缺省是主 Agent、子智能体和 fork 都收到。 */
  readonly roles?: readonly ContextAgentRole[];
  /** 在别的来源之间的先后，数字小的先写，默认 100。 */
  readonly order?: number;
  /**
   * 这一次请求要补进上下文的文字；返回 `undefined` 表示这次什么都不补。
   * 引擎对没变的文字去重，压缩之后会重新挂上，所以每次都返回当前的完整内容即可。
   */
  readonly supplement: (context: Context) => string | undefined;
};

/** 登记一个上下文来源，插件停用时自动撤销。这个来源每次请求补进一段文字。 */
export function provideContextSource(ctx: CordisContext, input: ContextSourceInput): void {
  const source: ContextSource = {
    id: input.kind,
    owner: input.owner,
    order: input.order ?? 100,
    criticality: "optional",
    fields: ["supplements"],
    get: (context, write) => {
      const text = input.supplement(context);
      if (text === undefined) return;
      write({ supplements: [{ id: input.kind, owner: input.owner, text, sourceEventSeq: -1, afterEventSeq: -1 }] });
    },
  };
  publish(ctx, input.kind, () => source, input.roles ? [...input.roles] : undefined);
}
