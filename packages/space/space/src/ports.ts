import type { SessionHandle } from "@actspace/session-persistence";
import type { AgentModelRef, SessionOwnershipInput, SessionWorktreeContext } from "@actspace/shared";
import type { WakeSessionOptions } from "@actspace/agent-service";

/** Host operations are resolved lazily: space.service is itself shared into agent.runtime. */
export interface SpaceRuntimePort {
  create(workDir: string | undefined, ownership: SessionOwnershipInput, worktree?: SessionWorktreeContext): Promise<string>;
  open(sessionId: string): Promise<SessionHandle>;
  prepare(session: SessionHandle, model: AgentModelRef | null): Promise<void> | void;
  wakeSession(sessionId: string, options: WakeSessionOptions): Promise<void>;
  wakePendingSessions(ids: Iterable<string>, options: WakeSessionOptions): Promise<void>;
  hold(sessionId: string): () => void;
  stop(sessionId: string): Promise<void>;
  archive(sessionId: string): Promise<void>;
  workspace(sessionId: string, workDir: string | undefined): Promise<void>;
  transcriptPath?(sessionId: string): string | undefined;
}
