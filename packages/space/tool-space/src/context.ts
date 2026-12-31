import type { ContextSource, SystemSection } from "@actspace/context-engine";
import type { AgentRecord, ContextTextGetter, RosterService, SpaceBoardService, SpaceService } from "@actspace/shared";
import type { ToolSpaceService } from "./service-keys.js";
import { TOOL_SPACE_PLUGIN_ID } from "./manifest.js";
import { renderBoardNotices, renderRosterSummary, renderSpaceContext, resolveText, textId } from "./texts.js";
import { SEND_FILE_TO_COMPUTER_DEFINITION, SEND_FILE_TO_SERVER_DEFINITION } from "./definitions.js";
import { HISTORY_TOOL_NAME, SPACE_TOOL_NAMES } from "./gate.js";

/**
 * The global roster as the coordinator sees it. `observe` keeps an in-memory version (only changes that touch the global
 * roster bump it); `agents()` lists again only when that version moved, so a request that finds the roster unchanged reads nothing.
 */
export type RosterWatch = {
  version(): number;
  agents(): Promise<readonly AgentRecord[]>;
  dispose(): void;
};
export function watchRoster(roster: Pick<RosterService, "list" | "observe">): RosterWatch {
  let version = 0,
    cache: { version: number; agents: readonly AgentRecord[] } | undefined;
  const off = roster.observe((change) => {
    // A local Agent being created or edited does not change what the coordinator can pick from.
    if ((change.type === "added" || change.type === "updated") && change.agent.scope !== "global") return;
    version += 1;
  });
  return {
    version: () => version,
    agents: async () => {
      if (cache?.version === version) return cache.agents;
      const seen = version,
        agents = await roster.list();
      cache = { version: seen, agents };
      return agents;
    },
    dispose: off,
  };
}

/**
 * One source per Agent scope; the context engine deduplicates unchanged supplements and restores them after compaction.
 *
 * The board notices ride the same source (V1-05 section 5): each request compares the board's notice version
 * (an in-memory number) and renders only when it, or the member list, changed; the engine appends a supplement only when
 * the text differs from the one already in the conversation. An idle member makes no request, so nothing is read or woken.
 * The coordinator also gets a roster summary (global Agents it could add), re-rendered only when the roster or the member list changed.
 */
export function createSpaceSource(
  service: ToolSpaceService,
  spaces: Pick<SpaceService, "sessionContext"> & { workerGuidance?(sessionId: string): Promise<string | undefined> },
  board: Pick<SpaceBoardService, "read" | "noticeDigest">,
  roster: Pick<RosterWatch, "version" | "agents">,
  getText?: ContextTextGetter,
): ContextSource {
  let version: number | undefined,
    text = "";
  // Per Space: the board file is read once, the first time a session of this source asks; after that only memory.
  const loaded = new Set<string>();
  const notices = new Map<string, { noticeVersion: number; spaceVersion: number; text: string | undefined }>();
  const rosterTexts = new Map<string, { rosterVersion: number; spaceVersion: number; text: string }>();
  const names = new Set(Object.values(SPACE_TOOL_NAMES).flat());
  return {
    id: "space",
    owner: TOOL_SPACE_PLUGIN_ID,
    order: 1000,
    criticality: "required",
    fields: ["system", "supplements", "tools"],
    get: async (context, write) => {
      const plan = service.planFor(context.request.sessionId),
        info = spaces.sessionContext(context.request.sessionId);
      const allowed = new Set(plan.tools);
      // Tool registry belongs to a Harness; filter per request so ordinary sessions receive zero Space tools.
      write({
        tools: context.content.tools
          .filter((tool) => (tool.name !== HISTORY_TOOL_NAME && !names.has(tool.name)) || allowed.has(tool.name))
          .map(tool => tool.name === "send_file"
            ? { ...tool, inputSchema: (plan.visitor ? SEND_FILE_TO_COMPUTER_DEFINITION : SEND_FILE_TO_SERVER_DEFINITION).inputSchema }
            : tool),
      });
      if (!plan.active || plan.visitor || !info) return;
      if (version !== info.version) {
        version = info.version;
        // These sessions get the Space instructions as a rule in the system prompt (`host/space-instructions`), not here.
        text = renderSpaceContext({ ...info, instructions: "" }, getText);
      }
      const id = `space-${info.role}`;
      const supplements = [
        { id: "space-info", owner: TOOL_SPACE_PLUGIN_ID, text, sourceEventSeq: -1, afterEventSeq: -1 },
      ];
      if (!info.archived) {
        if (!loaded.has(info.spaceId)) {
          await board.read(info.spaceId);
          loaded.add(info.spaceId);
        }
        const digest = board.noticeDigest(info.spaceId);
        let cached = notices.get(info.spaceId);
        if (!cached || cached.noticeVersion !== digest.version || cached.spaceVersion !== info.version) {
          cached = {
            noticeVersion: digest.version,
            spaceVersion: info.version,
            text: renderBoardNotices(digest, info, getText),
          };
          notices.set(info.spaceId, cached);
        }
        if (cached.text !== undefined)
          supplements.push({
            id: "space-board",
            owner: TOOL_SPACE_PLUGIN_ID,
            text: cached.text,
            sourceEventSeq: -1,
            afterEventSeq: -1,
          });
      }
      if (info.role === "coordinator" && !info.archived) {
        let cached = rosterTexts.get(info.spaceId);
        if (!cached || cached.rosterVersion !== roster.version() || cached.spaceVersion !== info.version) {
          const rosterVersion = roster.version();
          cached = {
            rosterVersion,
            spaceVersion: info.version,
            text: renderRosterSummary(await roster.agents(), info, getText),
          };
          rosterTexts.set(info.spaceId, cached);
        }
        supplements.push({
          id: "space-roster",
          owner: TOOL_SPACE_PLUGIN_ID,
          text: cached.text,
          sourceEventSeq: -1,
          afterEventSeq: -1,
        });
      }
      const sections: SystemSection[] = [
        { id, owner: TOOL_SPACE_PLUGIN_ID, order: 4900, content: resolveText(info.role, {}, getText), entry: { id: textId(info.role) } },
      ];
      if (info.role === "worker") {
        const guidance = await spaces.workerGuidance?.(context.request.sessionId);
        if (guidance) sections.push({ id: "system/bundle/agent-context", owner: TOOL_SPACE_PLUGIN_ID, order: 6000, content: guidance });
      }
      // The path holds only the Space id, so this section is the same on every request of the session.
      if (info.role === "coordinator" && info.instructionsPath !== undefined) {
        const variables = { path: info.instructionsPath };
        sections.push({
          id: "space-coordinator-instructions",
          owner: TOOL_SPACE_PLUGIN_ID,
          order: 4901,
          content: resolveText("coordinatorInstructions", variables, getText),
          entry: { id: textId("coordinatorInstructions"), variables },
        });
      }
      write({ system: { sections, modelFacts: [] }, supplements });
    },
  };
}
