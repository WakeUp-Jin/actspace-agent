import { expect, it } from "vitest";
import { htmlToText } from "./service.js";

it("turns an HTML mail body into plain text", () => {
  expect(htmlToText("<p>你好</p><div>第二行<br>第三行</div>")).toBe("你好\n第二行\n第三行\n");
  expect(htmlToText("<style>p{}</style><script>alert(1)</script>正文")).toBe("正文");
});

it("leaves no tag behind from nested or broken markup", () => {
  expect(htmlToText("<scr<script>x</script>ipt>alert(1)</script>")).not.toContain("<");
  expect(htmlToText("a <b<i>>c")).not.toContain("<");
});

it("decodes entities after stripping, so escaped brackets stay text", () => {
  expect(htmlToText("1 &lt; 2 &amp;&amp; &lt;b&gt;")).toBe("1 < 2 && <b>");
});
