import { expect, it, vi } from "vitest";
import { HostObservations } from "../observation.js";
import type { HostRequestContext } from "../server.js";
function observer(connectionId: string) {
  const sent: unknown[] = [], after: (() => void)[] = [], cleanup: (() => void)[] = [];
  const context: HostRequestContext = { deviceId: "device", connectionId, notify: (_method, event) => sent.push(event), onClose: callback => cleanup.push(callback), afterReply: callback => after.push(callback) };
  return { sent, context, reply: () => after.splice(0).forEach(f => { f(); }), close: () => cleanup.splice(0).forEach(f => { f(); }) };
}
const value = {kind:"session-changed"} as const;
it("retries a changing snapshot and sends only after the response", async () => {
  const hub = new HostObservations("epoch","host"), c = observer("connection");
  let reads = 0;
  const result = await hub.observe("session", async () => {
    if (++reads === 1) { hub.publish("session", value); return "stale"; }
    return "fresh";
  }, c.context);
  expect(reads).toBe(2); expect(result.snapshot).toBe("fresh"); expect(result.cursor).toBe(1);
  hub.publish("session",value); expect(c.sent).toEqual([]);
  c.reply();
  expect(c.sent).toEqual([{ subscriptionId:result.subscriptionId,generation:result.generation,epoch:"epoch",sourceHostId:"host",sourceEpoch:"epoch",cursor:2,value }]);
  expect(() => hub.unobserve(result.subscriptionId, "other")).toThrow("another connection");
  c.close(); hub.publish("session",value); expect(c.sent).toHaveLength(1);
});
it("releases only the overflowing subscription and requires resync", async () => {
  const hub = new HostObservations("epoch","h"), c = observer("c"), release = vi.fn();
  await hub.observe("s", async () => "snapshot", c.context,{release});
  for(let i=0;i<4097;i++) hub.publish("s",value);
  c.reply(); c.close();
  expect(c.sent).toMatchObject([{value:{kind:"resync-required"}}]); expect(release).toHaveBeenCalledOnce();
});
it("waits for the output page independently and drops queued events on unobserve",async()=>{
  const hub = new HostObservations("epoch","h"), a = observer("a"), b = observer("b");
  const opts = {output:()=>({runId:"r",revision:2})};
  const one = await hub.observe("s",async()=>1,a.context,opts);
  const two = await hub.observe("s",async()=>2,b.context,opts);
  expect(one.generation).not.toBe(two.generation);
  a.reply(); b.reply(); hub.publish("s",value);
  hub.outputSent("s",{runId:"r",next:2,chunks:[]},a.context);
  expect(a.sent).toEqual([]); a.reply(); expect(a.sent).toHaveLength(1);
  hub.unobserve(two.subscriptionId,"b"); b.reply(); expect(b.sent).toEqual([]);
  hub.publish("s",value); expect(a.sent).toHaveLength(2); hub.dispose();
});
