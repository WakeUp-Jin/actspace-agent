import {
  SpaceServiceError,
  type ContextTextGetter,
  type AddMemberInput,
  type SpaceParty,
  type SpaceService,
} from "@actspace/shared";
import type { RuntimeJsonValue } from "@actspace/shared/runtime-v2";
import type { ToolBodyResult, ToolRuntimeContract } from "@actspace/tool-runtime";
import type { ToolSpaceService } from "./service-keys.js";
import { TOOL_SPACE_PLUGIN_ID } from "./manifest.js";
import { resolveText } from "./texts.js";

type Args = Readonly<Record<string, RuntimeJsonValue>>;
export function registerSpaceTools(
  tools: ToolRuntimeContract,
  service: ToolSpaceService,
  spaces: Pick<SpaceService, "deliver" | "sessionContext" | "addMember" | "suggestKeep">,
  getText?: ContextTextGetter,
) {
  const register = (
    name: "message_agents" | "add_member" | "suggest_keep",
    properties: Record<string, unknown>,
    required: string[],
    run: (args: Args, sessionId: string, spaceId: string) => Promise<unknown>,
  ) =>
    tools.register({
      definition: {
        abiVersion: 2,
        pluginId: TOOL_SPACE_PLUGIN_ID,
        name,
        definitionVersion: 1,
        description: resolveText(name, {}, getText),
        inputSchema: { type: "object", properties, required, additionalProperties: false },
        effects: [],
        modes: ["plan", "agent"],
        concurrency: "exclusive",
        sensitiveArgumentPaths: [],
        resultSchemaVersion: 1,
      },
      executor: {
        concurrencySafe: false,
        execute: async (args, context): Promise<ToolBodyResult> => {
          try {
            const plan = service.planFor(context.sessionId),
              info = spaces.sessionContext(context.sessionId);
            if (!plan.active || !info)
              throw new SpaceServiceError("NOT_MEMBER", "This session is not a current Space member.");
            if (info.archived)
              throw new SpaceServiceError("ARCHIVED", "This Space is archived; restore it before using Space tools.");
            if (name !== "message_agents" && plan.role !== "coordinator")
              throw new SpaceServiceError(
                "BOARD_PERMISSION_DENIED",
                `Only the coordinator can use ${name}; Worker Agents cannot add members or suggest keeping Agents.`,
              );
            const result = await run(args, context.sessionId, info.spaceId);
            return {
              status: "completed",
              summary: name,
              modelOutput: [{ type: "text", text: JSON.stringify(result) }],
            };
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error),
              code = error instanceof SpaceServiceError ? error.code : "SPACE_TOOL_FAILED";
            return {
              status: "failed",
              summary: message,
              modelOutput: [{ type: "text", text: message }],
              failure: { code, message, retryable: false },
            };
          }
        },
      },
    });
  return [
    register(
      "message_agents",
      { to: { type: "array", minItems: 1, items: { type: "string" } }, text: { type: "string", minLength: 1 } },
      ["to", "text"],
      async (args, sessionId, spaceId) => {
        const info = spaces.sessionContext(sessionId)!;
        if (!Array.isArray(args.to) || !args.to.length)
          throw new SpaceServiceError("INVALID_ARGUMENT", "to must contain at least one recipient.");
        const to: SpaceParty[] = args.to.map((value) => {
          const name = string(value, "to");
          if (name === "coordinator" || name === "协调 Agent") return { kind: "coordinator" };
          const matches = info.members.filter((m) => m.agentId === name || m.name === name);
          if (matches.length !== 1)
            throw new SpaceServiceError(
              "NOT_MEMBER",
              `Recipient '${name}' is missing or ambiguous; use the member id.`,
            );
          return { kind: "agent", agentId: matches[0].agentId, name: matches[0].name };
        });
        return spaces.deliver({
          kind: "agent",
          spaceId,
          from:
            info.role === "coordinator"
              ? { kind: "coordinator" }
              : { kind: "agent", agentId: info.self.agentId!, name: info.self.name },
          to,
          text: string(args.text, "text"),
        });
      },
    ),
    register(
      "add_member",
      {
        agentId: { type: "string" },
        name: { type: "string" },
        description: { type: "string" },
        guidance: { type: "string" },
      },
      [],
      async (args, _sessionId, spaceId) => {
        if ((args.agentId !== undefined) === (args.name !== undefined))
          throw new SpaceServiceError(
            "INVALID_ARGUMENT",
            "Provide agentId or name + guidance, choosing exactly one mode.",
          );
        const input: AddMemberInput =
          args.agentId !== undefined
            ? { addedBy: "coordinator", agentId: string(args.agentId, "agentId") }
            : {
                addedBy: "coordinator",
                create: {
                  name: string(args.name, "name"),
                  description: args.description === undefined ? "" : string(args.description, "description"),
                  guidance: string(args.guidance, "guidance"),
                },
              };
        return spaces.addMember(spaceId, input);
      },
    ),
    register("suggest_keep", { agentId: { type: "string" } }, ["agentId"], async (args, _sessionId, spaceId) => ({
      suggested: await spaces.suggestKeep(spaceId, string(args.agentId, "agentId")),
    })),
  ];
}
function string(value: RuntimeJsonValue | undefined, key: string): string {
  if (typeof value !== "string" || !value.trim())
    throw new SpaceServiceError("INVALID_ARGUMENT", `${key} must be a non-empty string.`);
  return value;
}
