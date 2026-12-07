import { describe, expect, it } from "vitest";
import { isLoopbackHostAddress, isPrivateHostAddress, isReplacementHostText } from "../host-address";

describe("isPrivateHostAddress", () => {
  it.each(["10.0.4.12", "10.255.255.255", "172.16.0.1", "172.31.255.254", "192.168.1.20", "100.64.0.1", "100.127.255.254", "169.254.169.254"])("treats %s as private", (host) => {
    expect(isPrivateHostAddress(host)).toBe(true);
  });
  it.each(["115.159.41.52", "8.8.8.8", "172.15.0.1", "172.32.0.1", "100.63.0.1", "100.128.0.1", "192.169.0.1", "169.253.0.1", "11.0.0.1", "300.1.1.1", "agent.example.com", "ev"])("does not treat %s as private", (host) => {
    expect(isPrivateHostAddress(host)).toBe(false);
  });
  it.each(["fc00::1", "fd12:3456::1", "[fdff::1]", "fe80::1", "fe80::1%en0", "febf::1"])("treats IPv6 %s as private", (host) => {
    expect(isPrivateHostAddress(host)).toBe(true);
  });
  it.each(["2001:db8::1", "fe00::1", "fec0::1", "fbff::1", "::1"])("does not treat IPv6 %s as private", (host) => {
    expect(isPrivateHostAddress(host)).toBe(false);
  });
  it("does not count loopback as private", () => {
    expect(isPrivateHostAddress("127.0.0.1")).toBe(false);
    expect(isPrivateHostAddress("localhost")).toBe(false);
  });
});

describe("isLoopbackHostAddress", () => {
  it.each(["127.0.0.1", "127.8.9.10", "localhost", "LOCALHOST", "::1", "[::1]"])("treats %s as loopback", (host) => {
    expect(isLoopbackHostAddress(host)).toBe(true);
  });
  it.each(["128.0.0.1", "10.0.0.1", "example.com", "::2"])("does not treat %s as loopback", (host) => {
    expect(isLoopbackHostAddress(host)).toBe(false);
  });
});

describe("isReplacementHostText", () => {
  it("accepts a host name, an IPv4 and an IPv6 (bracketed or not); refuses a port, a path or spaces", () => {
    for (const text of ["115.159.41.52", "agent.example.com", "fd00::1", "[2001:db8::1]", " 10.0.0.1 "]) expect(isReplacementHostText(text)).toBe(true);
    for (const text of ["", "1.2.3.4:4317", "bad host", "a/b", "a?b", "user@host", "[::1"]) expect(isReplacementHostText(text)).toBe(false);
  });
});
