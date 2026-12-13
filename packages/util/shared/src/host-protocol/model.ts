import type { HostModelProgress } from "../ipc/host-model";

/** A connection change takes effect live. The old renderer can still display the write stage. */
export type HostModelApplyProgress = Omit<HostModelProgress, "stage" | "state" | "failure"> & {
  stage: "write";
  state: "running" | "completed" | "failed";
  failure?: { code: "rejected" | "error"; message?: string };
};

/** Provider fields accepted by the desktop manual connection form. */
export type HostProviderType = "openai-completions" | "openai-responses" | "anthropic-messages";
export type HostProviderAuthScheme = "bearer" | "x-api-key";
