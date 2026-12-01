import type { RuntimeModule } from "../../runtime-v2/runtime-loader";

/**
 * The launcher part of the runtime module, for registry tests that mock `bootDesktopRuntime`: every start is the
 * built-in level, with no fallbacks (the real `launchWithFallback` is covered in @actspace/runtime and
 * runtime-registry-fallback.test.ts).
 */
export function builtinLaunchModule(): RuntimeModule {
  const launchWithFallback: RuntimeModule["launchWithFallback"] = async (options) => {
    const value = await options.boot({ launch: { level: "builtin", refreshed: true } });
    await options.started?.(value);
    return { value, level: "builtin", fallbacks: [] };
  };
  return { launchWithFallback, deliverRestartNotices: async () => {} } as unknown as RuntimeModule;
}
