import { hasHistoryGeneration, HostError } from "@actspace/shared/host-protocol";

export function checkedSnapshot<T>(snapshot: T) {
  if (!hasHistoryGeneration(snapshot)) throw new HostError("INCOMPATIBLE_PROTOCOL", "Invalid session history generation");
  return snapshot;
}

export function checkedPage<T extends { readonly snapshot: unknown }>(page: T) {
  return { ...page, snapshot: checkedSnapshot(page.snapshot) };
}
