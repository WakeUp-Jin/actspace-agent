import type { SessionWorktreeContext } from "../session/events";

/**
 * Optional Host capability: open an isolated git worktree for a Worker session (V1-03 §4.2). A Host that cannot
 * (CLI, no git) simply does not provide it and the Space keeps the original directory. The desktop implements it
 * with the same worktree rules as its own 「Worktree」 run location.
 */
export const WORKTREE_HOST_PORT_ID = "actspace.host.worktree" as const;
export type HostWorktreeCreateResult =
  | { readonly status: "created"; readonly workspaceRoot: string; readonly worktree: SessionWorktreeContext }
  /** The directory is not a git repository: nothing to isolate, not an error. */
  | { readonly status: "not_repository" }
  /** Git is missing, the repository has no commit, a path conflicts...; `message` says why. The caller falls back to the original directory. */
  | { readonly status: "failed"; readonly message: string };
export interface HostWorktreePort {
  create(input: { readonly sourceWorkspaceRoot: string }): Promise<HostWorktreeCreateResult>;
  /** Undo a `create` whose session never came to exist. */
  remove(worktree: SessionWorktreeContext): Promise<void>;
}
