import type { HostResult, HostSessionPage } from "../src/host-protocol";

// Compare pages only within the same source service and session.
export function historySample(early: HostSessionPage, initial: HostResult<"sessions.observe">) {
  const previous: number = early.snapshot.historyGeneration;
  const current: number = initial.snapshot.observation.snapshot.historyGeneration;
  return { previous, current, sameHistory: previous === current };
}
