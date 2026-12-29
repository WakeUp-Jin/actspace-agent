import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const desktop = new URL("../../../apps/desktop/", import.meta.url);
const require = createRequire(new URL("package.json", desktop));
const { _electron } = require("playwright-core");
const root = await mkdtemp(join(tmpdir(), "actspace-cu-approval-"));
let electron;
try {
  await require("esbuild").build({
    stdin: {
      loader: "tsx", resolveDir: fileURLToPath(desktop), contents: `
        import { createRoot } from "react-dom/client";
        import { ActiveSessionContext } from "./src/renderer/session/active-session-context";
        import { ComputerUseApproval } from "./src/renderer/components/messages/ComputerUseApproval";
        createRoot(document.getElementById("root")).render(
          <ActiveSessionContext.Provider value={{sessionId:"fixture"}}>
            <ComputerUseApproval requestId="first" />
          </ActiveSessionContext.Provider>);
      `,
    },
    bundle: true, jsx: "automatic", outfile: join(root, "card.js"),
    define: { "process.env.NODE_ENV": '"production"', "import.meta.env.DEV": "false" },
  });
  await writeFile(join(root, "card.html"), '<meta charset="utf-8"><div id="root"></div><script src="./card.js"></script>');
  electron = await _electron.launch({
    executablePath: require("electron"), args: [fileURLToPath(new URL("approval-electron.mjs", import.meta.url))],
    env: { ...process.env, ACTSPACE_HOME: root, ACTSPACE_APPROVAL_FIXTURE: "1" }, timeout: 20000,
  });
  const page = await electron.firstWindow({ timeout: 12000 });
  page.setDefaultTimeout(7000);
  page.on("pageerror", error => console.error(error.message));
  for (const [scenario, name] of [
    ["legacy", "打开应用"], ["deny", "拒绝"], ["allow", "始终允许并打开"],
    ["direct-deny", "拒绝"], ["direct-guide", "只指给我看"], ["direct-once", "允许这一次"],
  ]) {
    await electron.evaluate((_, s) => globalThis.approvalFixture.show(s), scenario);
    await page.getByText(/酷狗音乐/).waitFor();
    await page.getByRole("button", { name, exact: true }).click();
    await page.getByText("已提交决定", { exact: true }).waitFor();
    await electron.evaluate((_, s) => globalThis.approvalFixture.verify(s), scenario);
    console.log("Electron approval passed", scenario);
  }
} finally {
  await electron?.close();
  await rm(root, { recursive: true, force: true });
}
