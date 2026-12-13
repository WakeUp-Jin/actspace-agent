// Caller-only CLI fixture. The first send fails before it can reach the peer.
// After a busy lookup the real executor must confirm absence before any retry.
import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { PeerLinks } from "../../../packages/connections/connections/dist/peers.js";
import { HostError } from "../../../packages/util/shared/dist/host-protocol/index.js";

const request = PeerLinks.prototype.request;
const log = (id, event) => appendFileSync(join(process.env.HOME, "attempts"), id + " " + event + "\n");
let recover, busy = true;
PeerLinks.prototype.request = async function (id, p) {
  if (p.method === "call.submit") {
    const { input, callId } = p.call;
    log(callId, "submit");
    if (input === "bad") throw Object.assign(new Error("Host operation failed"), { code: -32603 });
    if (input === "recover" && !recover) {
      recover = callId;
      throw new HostError("MAINTENANCE", "reply unavailable", true);
    }
  }
  if (p.method === "call.lookup" && p.callId === recover) {
    if (busy) {
      busy = false;
      log(recover, "limit");
      throw new HostError("LIMIT_EXCEEDED", "busy", true);
    }
    const answer = await request.call(this, id, p);
    log(recover, answer === null ? "absent" : "received");
    return answer;
  }
  return request.call(this, id, p);
};
