import { hostPlugin } from "./host.js";
import { sessionsPlugin } from "./sessions.js";
import { sideChatPlugin } from "./sideChat.js";
import { contextPlugin } from "./context.js";
import { backgroundTasksPlugin } from "./backgroundTasks.js";
import { subagentsPlugin } from "./subagents.js";
import { tasksPlugin } from "./tasks.js";
import { computerUsePlugin } from "./computer-use.js";
import { artifactsPlugin } from "./artifacts.js";
import { handPlugin } from "./hand.js";
import type { HostMethodRegistry, HostRpcOptions } from "../rpc.js";

export const globalPlugins = [hostPlugin, sessionsPlugin, sideChatPlugin, contextPlugin, backgroundTasksPlugin, subagentsPlugin, tasksPlugin, artifactsPlugin, computerUsePlugin, handPlugin];

export function mountGlobalPlugins(options: HostRpcOptions, registry: HostMethodRegistry) {
  const cleanup: (() => void)[] = [];
  const dispose = () => { for (const remove of cleanup.splice(0).reverse()) remove(); };
  try {
    for (const plugin of globalPlugins) cleanup.push(plugin.apply(options, registry));
    registry.profileReady(options.config?.workspaces ?? []);
  } catch (error) { dispose(); throw error; }
  return dispose;
}
