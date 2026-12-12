import { HostRequestError, HostError, type HostMethod, type HostResult } from "@actspace/shared/host-protocol";
import type { HostMethodRegistry, HostRpcOptions } from "../rpc.js";
import type { HostRequestContext } from "../server.js";

export type Params = Readonly<Record<string, unknown>>;
export function fields(input: Params, allowed: readonly string[]) {
  if (Object.keys(input).some(key => !allowed.includes(key))) throw new HostRequestError("Unexpected Host parameter");
}
export function missing(method: HostMethod) { return new HostError("MISSING_CAPABILITY", `没有这个能力: ${method}`); }
export function isHandSession(options: HostRpcOptions, id: string) {
  return options.hand?.isHandSession(id) ?? /^hand_[0-9a-f]{32}$/u.test(id);
}
export function workspace(options: HostRpcOptions) {
  if (!options.workspace) throw missing("workspaces.list");
  return options.workspace;
}

type Install = {
  options: HostRpcOptions;
  registry: HostMethodRegistry;
  add<M extends HostMethod>(method: M, run: (params: Params, context: HostRequestContext) => Promise<HostResult<M>>): void;
};
/** 每个全局插件独立持有登记。装配中断时仅撤销本插件已装上的方法。 */
export function defineHostPlugin(name: string, install: (context: Install) => void) {
  return {
    name,
    apply(options: HostRpcOptions, registry: HostMethodRegistry) {
      const removals: (() => void)[] = [];
      const dispose = () => { for (const remove of removals.splice(0).reverse()) remove(); };
      try {
        install({ options, registry, add(method, run) { removals.push(registry.add(method, 1, run)); } });
        registry.ownMethods(name, dispose);
      } catch (error) { dispose(); throw error; }
      return dispose;
    },
  };
}
