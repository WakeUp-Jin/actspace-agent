/** 「自写插件包」一组的纯函数：生效时机、状态、回退提示条的文案和显示条件。 */
import type { PluginBundleItem, PluginBundlesState, PluginEffectiveTiming, PluginFallbackInfo, PluginLaunchLevel, PluginSetBundleEnabledResult } from "@actspace/shared";

export const TIMING_TEXT: Record<PluginEffectiveTiming, string> = {
  "next-step": "下一步生效",
  idle: "空闲后生效",
  restart: "重启后生效",
};

export const BUNDLE_STATUS_TEXT: Record<PluginBundleItem["status"], string> = {
  running: "运行中",
  failed: "加载失败",
  disabled: "未启用",
  "not-loaded": "本次未加载",
};

/** 一次开关操作的结果：生效时机的提示，或失败原因。 */
export type BundleSwitchOutcome =
  | { kind: "effective"; timing: PluginEffectiveTiming; /** 空闲时当场换好了，不用等。 */ done?: true }
  | { kind: "failed"; failures: { message: string; judgement?: string }[]; nextStep: string };

export function outcomeOf(result: PluginSetBundleEnabledResult): BundleSwitchOutcome {
  if (result.application === "applied") return result.effective === "idle" ? { kind: "effective", timing: "idle", done: true } : { kind: "effective", timing: result.effective ?? "next-step" };
  if (result.application === "pending-idle") return { kind: "effective", timing: "idle" };
  if (result.application === "restart-required") return { kind: "effective", timing: "restart" };
  return { kind: "failed", failures: result.failures?.length ? result.failures : [{ message: result.nextStep }], nextStep: result.nextStep };
}

/** 开关结果旁的小标签：当场换好的写「已生效」，其余写生效时机。 */
export function outcomeText(outcome: Extract<BundleSwitchOutcome, { kind: "effective" }>): string {
  return outcome.done ? "已生效" : TIMING_TEXT[outcome.timing];
}

export function firstLine(text: string): string {
  return text.split("\n").find((line) => line.trim() !== "")?.trim() ?? text.trim();
}

/** 回到了哪一级。`pending`、`approved` 都是「已批准的版本」。 */
export function levelText(level: PluginLaunchLevel | null): string {
  if (level === "builtin") return "本次启动只加载了内置插件。";
  if (level === "last-good") return "已回到上一个能用的版本。";
  if (level === null) return "本次没有启动成功。";
  return "这次修改没有生效，已回到已批准的版本。";
}

export type FallbackBanner = { title: string; sub: string; first: string; full: string };

/**
 * 回退记录是否要在这一组顶部显示：这次启动没起来或回到了更低一级；
 * 或者回到了已批准的版本（level 仍是 approved / pending），但引起回退的那条修改还没处理完（`fallbackEdit`）；
 * 或者记录指的包这次确实没加载。那条修改被丢弃、改好重新提交或被更新的批准取代之后，横幅就消失。
 */
export function shouldShowFallback(state: Pick<PluginBundlesState, "fallback" | "fallbackEdit" | "level" | "bundles">): boolean {
  const { fallback, level, bundles } = state;
  if (fallback === null) return false;
  if (level === null || level === "last-good" || level === "builtin") return true;
  if (state.fallbackEdit !== null) return true;
  return fallback.scope === "bundle" && bundles.some((bundle) => bundle.name === fallback.bundle && bundle.status === "failed");
}

/** `edit` is the unresolved failed edit (`PluginBundlesState.fallbackEdit`); the sub line names it. */
export function fallbackBanner(fallback: PluginFallbackInfo, level: PluginLaunchLevel | null, edit: string | null = null): FallbackBanner {
  const where = fallback.failure.pluginId ? `${fallback.failure.pluginId}：` : "";
  const full = [fallback.failure.message, fallback.failure.stack].filter(Boolean).join("\n");
  const first = `${where}${firstLine(fallback.failure.message)}`;
  if (fallback.scope === "bundle") {
    return { title: `${fallback.bundle ? `插件包 ${fallback.bundle}` : "插件包"} 加载失败，已跳过`, sub: "其余插件包照常加载。", first, full };
  }
  const who = fallback.scope === "host" ? "Host 插件" : "自写插件";
  return { title: `${who}出错，启动回退了`, sub: edit ? `修改 ${edit} 重启后加载失败，${levelText(level)}` : levelText(level), first, full };
}

/** 重启确认的说明；没有运行中的会话时不需要确认。 */
export function restartConfirmText(running: number): string {
  return `有 ${running} 个会话正在运行，重启会停止它们。`;
}

/** 等空闲的修改的说明：还有几个在运行；没读到数量时只说在等。 */
export function idleWaitText(pending: NonNullable<PluginBundlesState["pendingIdle"]>, users: number | undefined): string {
  return users === undefined ? `${pending.edit} 等进行中的对话都结束后生效。` : `${pending.edit} 等进行中的对话都结束后生效，现在还有 ${users} 个在运行。`;
}

/** 包带来的上下文改动，写在行里「替换内置」同一排的灰字：「改了 N 个文本条目」「带了 M 个 Skill」。数量是 0 或旧 Host 没给时不写。 */
export function bundleContextNotes(bundle: Pick<PluginBundleItem, "textEntries" | "skills">): string[] {
  return [
    ...(bundle.textEntries ? [`改了 ${bundle.textEntries} 个文本条目`] : []),
    ...(bundle.skills ? [`带了 ${bundle.skills} 个 Skill`] : []),
  ];
}
