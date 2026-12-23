/**
 * 去掉密钥、Bearer 令牌和网址里的用户名密码（`scheme://user:password@`）。
 *
 * 网址那条正则先找字面量 `://`，再回头确认前面是协议名。把协议名写在最前面意思一样，但引擎会从每个字母起各试一遍：
 * 一长串没有空白的字母数字上耗时随长度的平方增长，3.2 万字符约 0.8 秒。把回头看的断言放在 `://` 前面也一样慢。
 */
export function redactLlmText(value: string): string {
  return value
    .replace(/\b(?:sk|key|token)-[A-Za-z0-9_-]{8,}\b/g, "[REDACTED]")
    .replace(/Bearer\s+[^\s]+/gi, "Bearer [REDACTED]")
    .replace(/:\/\/(?<=[a-z][a-z0-9+.-]*:\/\/)[^@\s/]+@/gi, "://[REDACTED]@");
}
export function redactLlmHeaders(headers: Readonly<Record<string, string>>): Readonly<Record<string, string>> { const output: Record<string, string> = {}; for (const [key, value] of Object.entries(headers)) output[key] = /authorization|api[-_]?key|secret|password|cookie|proxy/i.test(key) ? "[REDACTED]" : redactLlmText(value); return Object.freeze(output); }
