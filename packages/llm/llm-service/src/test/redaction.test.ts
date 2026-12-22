import { describe, expect, it } from "vitest";
import { redactLlmText } from "../redaction.js";

const KEYS = /\b(?:sk|key|token)-[A-Za-z0-9_-]{8,}\b/g;
const BEARER = /Bearer\s+[^\s]+/gi;
/**
 * 最直白的写法：协议名写在正则最前面。结果对，但在一长串没有空白的字母数字上耗时随长度的平方增长，
 * 所以只在这里当对照，喂给它的输入都很短。
 */
const PLAIN_URL_USERINFO = /([a-z][a-z0-9+.-]*:\/\/)[^@\s/]+@/gi;

function seededRandom(seed: number): () => number {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let mixed = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
  };
}

const PIECES = ["a", "Z", "9", "+", ".", "-", "_", ":", "/", "@", " ", "\n", "://", "//", "u", "pw", "https", "sk-", "key-", "Bearer ", "abcdefgh", "é", "$1", "$&"];

describe("redactLlmText", () => {
  it.each([
    ["https://user:pa55@api.example.com/v1", "https://[REDACTED]@api.example.com/v1"],
    ["HTTP://USER@HOST", "HTTP://[REDACTED]@HOST"],
    ["git+ssh://git@github.com/acme/repo.git", "git+ssh://[REDACTED]@github.com/acme/repo.git"],
    ["redis://:s3cret@cache:6379", "redis://[REDACTED]@cache:6379"],
    ["proxy http://a:b@one failed, retry socks5://c:d@two", "proxy http://[REDACTED]@one failed, retry socks5://[REDACTED]@two"],
    ["a://b://user@host", "a://b://[REDACTED]@host"],
  ])("hides the user name and password in %s", (input, expected) => {
    expect(redactLlmText(input)).toBe(expected);
  });

  it.each([
    "https://api.example.com/users/me@example.com",
    "mailto:me@example.com",
    "://user@host",
    "1://user@host",
    "https:// user@host",
  ])("leaves %s alone", (input) => {
    expect(redactLlmText(input)).toBe(input);
  });

  it("hides provider keys and bearer tokens", () => {
    expect(redactLlmText("401 for sk-abcdefgh12345678, header Authorization: Bearer eyJhbGciOi.payload"))
      .toBe("401 for [REDACTED], header Authorization: Bearer [REDACTED]");
  });

  it("gives the same result as the plain form on generated text", () => {
    const random = seededRandom(20_261_222);
    const noise = (most: number): string => {
      let text = "";
      for (let left = Math.floor(random() * (most + 1)); left > 0; left--) text += PIECES[Math.floor(random() * PIECES.length)];
      return text;
    };
    let rewritten = 0, untouched = 0;
    for (let round = 0; round < 20_000; round++) {
      let text = noise(3);
      for (let urls = 1 + Math.floor(random() * 2); urls > 0; urls--) text += `${noise(3)}://${noise(3)}@${noise(3)}`;
      const before = text.replace(KEYS, "[REDACTED]").replace(BEARER, "Bearer [REDACTED]");
      const expected = before.replace(PLAIN_URL_USERINFO, "$1[REDACTED]@");
      if (expected === before) untouched++; else rewritten++;
      expect(redactLlmText(text), JSON.stringify(text)).toBe(expected);
    }
    // 两种情况都要有足够多的样本：网址规则改写了的，和长得像但不该改的。
    expect(rewritten).toBeGreaterThan(2_000);
    expect(untouched).toBeGreaterThan(2_000);
  });

  it("stays linear on long text without whitespace", () => {
    // 协议名写在正则最前面时，前三种输入是平方级的：实测 3.2 万字符约 0.8 秒，20 万字符约 30 秒。
    // 把「前面是协议名」的断言放在 `://` 之前的写法同样是平方级的，第四种输入是它最慢的一种。
    const long = "a".repeat(100_000);
    const cases: ReadonlyArray<readonly [input: string, expected?: string]> = [
      [long + long],
      [`${long}://${long}`],
      ["QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVo0123456789+.-".repeat(4_200)],
      [`${"1".repeat(200_000)}://user@host`],
      ["a://".repeat(50_000)],
      [`x://${long}${long}`],
      [`${long}://user:pa55@host/${long}`, `${long}://[REDACTED]@host/${long}`],
    ];
    for (const [input, expected = input] of cases) {
      const startedAt = performance.now();
      const output = redactLlmText(input);
      expect(performance.now() - startedAt).toBeLessThan(1_000);
      expect(output === expected).toBe(true);
    }
  });
});
