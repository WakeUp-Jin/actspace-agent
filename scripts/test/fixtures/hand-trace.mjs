// Observe the initiator's real connection without changing requests or responses.
import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { RemoteHostRegistry } from "../../../packages/connections/connections/dist/registry.js";

const original = RemoteHostRegistry.prototype.call;
RemoteHostRegistry.prototype.call = function (hostId, method, params, ...rest) {
  if (method.startsWith("hand.") && params.callId) {
    const row = [params.callId, method, params.evaluationId?.slice(0, 8)].filter(Boolean);
    appendFileSync(join(process.env.HOME, "attempts"), row.join(" ") + "\n");
  }
  return original.call(this, hostId, method, params, ...rest);
};
