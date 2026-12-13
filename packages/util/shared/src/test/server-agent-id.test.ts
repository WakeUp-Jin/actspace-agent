import { describe, expect, it } from "vitest";
import { hostIdOfServerAgent, SERVER_AGENT_ID_PREFIX, serverAgentAddress, serverAgentId } from "../space";

describe("server Agent identity", () => {
  it("maps a host to a stable Agent id and only decodes server ids", () => {
    expect(SERVER_AGENT_ID_PREFIX).toBe("agt_peer_");
    expect(serverAgentId("h1")).toBe("agt_peer_2_h1_agt_main");
    expect(hostIdOfServerAgent("agt_peer_2_h1_agt_main")).toBe("h1");
    expect(serverAgentAddress(serverAgentId("h_agt_a", "agt_x"))).toEqual({hostId:"h_agt_a",agentId:"agt_x"});
    expect(serverAgentId("h", "agt_a_agt_x")).not.toBe(serverAgentId("h_agt_a", "agt_x"));
    expect(serverAgentAddress("agt_peer_1_h1_agt_main")).toBeNull();
    expect(serverAgentAddress("agt_srv_h1")).toBeNull();
    expect(hostIdOfServerAgent("agt_x")).toBeNull();
  });
});
