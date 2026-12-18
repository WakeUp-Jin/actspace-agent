import { ACTSPACE_SERVICE_IDS, getService, requireService, serviceKey, serviceView, type CordisContext } from "@actspace/cordis-adapter";
import type { DiscardResult, StartEditResult, SubmitResult } from "@actspace/harness-repo";
import { HOST_READABLE_FILES_SERVICE, HOST_WRITABLE_ROOTS_SERVICE, TOOL_RUNTIME_SERVICE, type ToolExecutionContext, type ToolRuntimeContract } from "@actspace/tool-runtime";
import { registerPluginEditTexts } from "./texts.js";
import type { ContextTextsService, ContextTextGetter } from "@actspace/shared";
import type { InspectInput, InspectResult } from "./inspect-types.js";
import type { PluginEditRootsSnapshot } from "./roots.js";
import {
  formatDiscard, formatStart, formatSubmit, inspectOutput, parseCopyInput, parseDiscardInput, parseInspectInput, parseStartInput, parseSubmitInput, PLUGIN_EDIT_TOOL_NAMES, PLUGIN_EDIT_TOOLS,
  stackLines, type PluginEditCopyInput, type PluginEditDiscardInput, type PluginEditStartInput, type PluginEditSubmitInput, type PluginEditToolName,
} from "./tools.js";

/**
 * The plugin edit flow as the Host hands it to each Harness generation (`actspace.host.agent` `pluginEdits`). The
 * flow itself (`PluginEdits`) lives on the Host and outlives generations; `roots` is the list of directories it
 * opens to the Agent, which this entry copies into its generation's file access checks.
 */
export type PluginEditsPort = {
  readonly roots: { subscribe(listener: (snapshot: PluginEditRootsSnapshot) => void): () => void };
  inspect(input: InspectInput, context: ToolExecutionContext): Promise<InspectResult>;
  start(input: PluginEditStartInput, context: ToolExecutionContext): Promise<StartEditResult>;
  copy(input: PluginEditCopyInput, context: ToolExecutionContext): Promise<string[]>;
  submit(input: PluginEditSubmitInput, context: ToolExecutionContext): Promise<SubmitResult>;
  discard(input: PluginEditDiscardInput, context: ToolExecutionContext): Promise<DiscardResult>;
};

/** 这个包用到的 Agent Host 端口：Host 给了 `pluginEdits` 才能编写插件。 */
export const PLUGIN_EDITS_HOST_VIEW = serviceView<{ readonly pluginEdits?: PluginEditsPort }>(ACTSPACE_SERVICE_IDS.hostAgent);

export const inject = ["context.texts", "tools.runtime", "actspace.host.agent", "actspace.host-writable-roots", "actspace.host-readable-files"];

const INPUT_ERRORS = new Set(["ToolInputError", "EditInputError", "InspectInputError", "CopyBuiltinError"]);

/** A per-generation entry: registers the five tools and keeps this generation's file access in step with the Host's roots. */
export function apply(ctx: CordisContext): void {
  const texts = requireService(ctx, serviceKey<ContextTextsService>("context.texts"), "plugin-manager");
  const stopTexts = registerPluginEditTexts(texts);
  const tools = getService(ctx, TOOL_RUNTIME_SERVICE);
  if (!tools) { stopTexts(); throw new Error("插件编写需要 tools.runtime。"); }
  const host = getService(ctx, PLUGIN_EDITS_HOST_VIEW);
  const port = host?.pluginEdits;

  const stopRoots = port ? syncRoots(ctx, port) : () => undefined;
  const handles: ReturnType<ToolRuntimeContract["register"]>[] = [];
  try {
    for (const name of PLUGIN_EDIT_TOOL_NAMES) {
      const spec = PLUGIN_EDIT_TOOLS[name];
      handles.push(tools.register({
        definition: {
          abiVersion: 2, pluginId: "actspace.plugin-manager", name, definitionVersion: 1, description: spec.description, inputSchema: spec.inputSchema as never,
          effects: name === "harness_inspect" ? [] : [{ capabilityId: "process", mode: "execute", resourceScope: "workspace" }],
          modes: ["agent"], concurrency: "exclusive", sensitiveArgumentPaths: [], resultSchemaVersion: 1,
        },
        executor: { execute: (args, context) => run(name, port, args, context, (id, variables) => texts.get(id, variables)) },
        // Nothing to ask here: start and discard only touch the edit's worktree; submit asks the user itself (one approval with the review).
        permission: { extractResources: () => [], evaluate: () => ({ kind: "allow" }) },
      }));
    }
  } catch (error) {
    for (const handle of handles) { handle.beginDrain(); void handle.dispose(); }
    stopRoots();
    stopTexts();
    throw error;
  }
  ctx.provide?.("tools.plugin-manager", { definitions: handles.map((handle) => handle.registration.definition) });
  ctx.effect?.(() => async () => {
    for (const handle of handles) handle.beginDrain();
    await Promise.all(handles.map((handle) => handle.dispose()));
    stopRoots();
    stopTexts();
  }, "tools.plugin-manager");
}

async function run(name: PluginEditToolName, port: PluginEditsPort | undefined, args: Readonly<Record<string, unknown>>, context: ToolExecutionContext, getText?: ContextTextGetter) {
  if (!port) return failed("PLUGIN_EDITS_UNAVAILABLE", "这次运行没有插件编写：Host 没有提供 pluginEdits（例如固定 Harness 的评估运行）。");
  try {
    switch (name) {
      case "harness_inspect": {
        const result = await port.inspect(parseInspectInput(args), context);
        return { status: "completed" as const, summary: result.query === "overview" ? "Harness 概览" : `Harness ${result.query}`, modelOutput: [{ type: "json" as const, value: inspectOutput(result) as never }] };
      }
      case "plugin_edit_start": {
        const result = await port.start(parseStartInput(args), context);
        const editName = result.record.displayName ?? result.record.name;
        return completed(result.existing ? `修改 ${editName} 已存在` : `开始修改 ${editName}`, formatStart(result, getText));
      }
      case "plugin_edit_copy": {
        const copied = await port.copy(parseCopyInput(args), context);
        if (!copied.length) return completed("复制插件", "没有新增文件。");
        const targets = new Set<string>();
        for (const file of copied) {
          const directory = /^bundles\/[^/]+\//.exec(file.replaceAll("\\", "/"))?.[0];
          if (directory) targets.add(directory);
        }
        const directories = [...targets].map(path => "目标目录：" + path);
        return completed("复制插件", [...directories, ...copied.filter(path => !targets.has(path))].join("\n"));
      }
      case "plugin_edit_submit": {
        const input = parseSubmitInput(args);
        const result = await port.submit(input, context);
        return completed(`提交结果：${result.application}`, formatSubmit(input.name, result, getText));
      }
      case "plugin_edit_discard": {
        const input = parseDiscardInput(args);
        return completed(`放弃修改 ${input.name}`, formatDiscard(input.name, await port.discard(input, context), getText));
      }
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (error instanceof Error && INPUT_ERRORS.has(error.name)) return failed("INVALID_INPUT", message);
    const stack = error instanceof Error && error.stack ? ["", "调用栈：", ...stackLines(error.stack)].join("\n") : "";
    return failed("PLUGIN_EDIT_FAILED", `${message}${stack}`);
  }
}

function completed(summary: string, text: string) {
  return { status: "completed" as const, summary, modelOutput: [{ type: "text" as const, text }] };
}

function failed(code: string, message: string) {
  return { status: "failed" as const, summary: message.split("\n")[0]!, modelOutput: [{ type: "text" as const, text: message }], failure: { code, message, retryable: false } };
}

/** Copies the Host's roots into this generation's `HostWritableRoots` / `HostReadableFiles` and follows them; returns the stop. */
function syncRoots(ctx: CordisContext, port: PluginEditsPort): () => void {
  const writable = getService(ctx, HOST_WRITABLE_ROOTS_SERVICE);
  const readable = getService(ctx, HOST_READABLE_FILES_SERVICE);
  let current: PluginEditRootsSnapshot = { readable: [], writable: [] };
  const sync = (next: PluginEditRootsSnapshot) => {
    const keep = new Set(next.writable.map((item) => item.root));
    for (const item of current.writable) if (!keep.has(item.root)) writable?.remove(item.root);
    for (const root of current.readable) if (!next.readable.includes(root)) readable?.removeDirectory(root);
    for (const item of next.writable) writable?.add(item.root, item.options);
    for (const root of next.readable) readable?.addDirectory(root);
    current = next;
  };
  const unsubscribe = port.roots.subscribe(sync);
  return () => { unsubscribe(); sync({ readable: [], writable: [] }); };
}
