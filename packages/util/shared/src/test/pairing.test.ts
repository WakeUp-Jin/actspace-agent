import { describe, expect, it } from "vitest";
import {
  connectionCodeEndpoint, formatConnectionCode, formatPairCode, normalizePairCode, parseConnectionCode,
  PAIR_CODE_ALPHABET, PAIR_CODE_LENGTH, PAIR_CODE_MAX_WRONG_ATTEMPTS,
} from "../host-protocol/pairing.js";

describe("pairing code helpers", () => {
  it("leaves out the characters that are easy to misread", () => {
    for (const ch of "0O1IL") expect(PAIR_CODE_ALPHABET).not.toContain(ch);
    expect(new Set(PAIR_CODE_ALPHABET).size).toBe(PAIR_CODE_ALPHABET.length);
    expect(PAIR_CODE_LENGTH).toBe(8);
    expect(PAIR_CODE_MAX_WRONG_ATTEMPTS).toBe(5);
  });

  it("normalizes loose input to eight upper-case characters and refuses the rest", () => {
    expect(normalizePairCode("k7qd-m2xp")).toBe("K7QDM2XP");
    expect(normalizePairCode(" K7QD M2XP ")).toBe("K7QDM2XP");
    for (const bad of ["K7QDM2X", "K7QDM2XPA", "K7QDM2X0", "K7QDM2XO", "K7QDM2X1", "K7QDM2XI", "K7QDM2XL", "", "K7QD-M2X!"]) expect(normalizePairCode(bad), bad).toBeNull();
    expect(formatPairCode("K7QDM2XP")).toBe("K7QD-M2XP");
  });

  it("round-trips a connection code and points at the plain ws:// endpoint", () => {
    const code = { host: "192.168.1.20", port: 4317, code: "K7QDM2XP" };
    expect(formatConnectionCode(code)).toBe("actspace://192.168.1.20:4317/K7QD-M2XP");
    expect(parseConnectionCode("actspace://192.168.1.20:4317/K7QD-M2XP")).toEqual(code);
    expect(parseConnectionCode("  actspace://192.168.1.20:4317/k7qdm2xp ")).toEqual(code);
    expect(connectionCodeEndpoint(code)).toBe("ws://192.168.1.20:4317/rpc");
    const v6 = { host: "fd00::1", port: 4317, code: "K7QDM2XP" };
    expect(formatConnectionCode(v6)).toBe("actspace://[fd00::1]:4317/K7QD-M2XP");
    expect(parseConnectionCode(formatConnectionCode(v6))).toEqual(v6);
    expect(connectionCodeEndpoint(v6)).toBe("ws://[fd00::1]:4317/rpc");
  });

  it("refuses connection codes that are not well formed", () => {
    for (const bad of ["http://1.2.3.4:4317/K7QD-M2XP", "actspace://1.2.3.4/K7QD-M2XP", "actspace://1.2.3.4:0/K7QD-M2XP", "actspace://1.2.3.4:70000/K7QD-M2XP", "actspace://1.2.3.4:4317/SHORT", "actspace://:4317/K7QD-M2XP", "actspace://1.2.3.4:4317/K7QD-M2X0", ""]) expect(parseConnectionCode(bad), bad).toBeNull();
  });
});
