import type { SessionSurfaceView } from "@actspace/session-journal";
import type { CompactionPolicy } from "./policy.js";

export type CompactionRegion = { readonly start: number; readonly end: number };

export function chooseCompactionRegion(surface: SessionSurfaceView, policy: CompactionPolicy, overflow = false): CompactionRegion | null {
  const minimum = overflow ? 1 : policy.minimumRegionEntries;
  if (surface.entries.length < minimum) return null;
  let end = overflow ? surface.entries.length - 1 : Math.max(minimum, surface.entries.length - 1);
  // A result belongs to the preceding assistant batch. Keep the whole group.
  while (end > 0 && surface.entries[end]?.node.kind === "tool-result") end--;
  if (end < minimum) return null;
  return Object.freeze({ start: 0, end });
}
