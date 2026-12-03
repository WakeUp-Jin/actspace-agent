import { BASE_HARNESS_ID, ContextTextHub, ContextTextsHandle } from "./hub.js";

/**
 * A registry with no Harness split: one hub, one owner. Code that has a single registry (tests, tools) uses this;
 * the Host uses `ContextTextHub`, which keeps each Harness's texts apart.
 */
export class ContextTextRegistry extends ContextTextsHandle {
  constructor() {
    super(new ContextTextHub(), { defaultOwners: ["host", BASE_HARNESS_ID], defaultOwner: BASE_HARNESS_ID, batchOwner: BASE_HARNESS_ID });
  }
}
