export { sessionScriptDirectory as sessionScratchDirectory } from "@actspace/sandbox/node-ports";

/**
 * Which Session's scratch directory a Session works in: its own, unless it shares another's. A forked subagent shares
 * its parent's, because it inherits the parent's conversation and system prompt and both name that path.
 */
export class ScratchOwners {
  readonly #owners = new Map<string, string>();
  readonly ownerOf = (sessionId: string): string => this.#owners.get(sessionId) ?? sessionId;
  share(sessionId: string, ownerSessionId: string): () => void {
    this.#owners.set(sessionId, this.ownerOf(ownerSessionId));
    return () => { this.#owners.delete(sessionId); };
  }
}
