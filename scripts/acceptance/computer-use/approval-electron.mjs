// Test-only desktop process. Real preload, IPC guards, direct routes, Host plugin, approval
// broker and controller. Replace only the RPC transport, model turn and the OS target.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { app, BrowserWindow, ipcMain } from "electron";
import { HostApprovalBroker } from "../../../packages/host/agent-host/dist/approval.js";
import { ApplicationApprovals, ApplicationGrants } from "../../../packages/host/agent-host/dist/computer-use-applications.js";
import { HostComputerUse } from "../../../packages/host/agent-host/dist/computer-use.js";
import { computerUsePlugin } from "../../../packages/host/agent-host/dist/plugins/computer-use.js";
import { FakeComputerUseProvider } from "../../../packages/computer-use/computer-use/dist/testing.js";

const desktop = new URL("../../../apps/desktop/", import.meta.url);
const require = createRequire(new URL("package.json", desktop));
const { registerDirect } = require("./dist-electron/main/ipc/direct.js");
const { IPC_INPUT_GUARDS } = require("./dist-electron/main/ipc/guards.js");
const { computerUse } = require("@actspace/shared/desktop-bridge").desktopBridgeContract;
const root = process.env.ACTSPACE_HOME;
assert.ok(root && process.env.ACTSPACE_APPROVAL_FIXTURE === "1");
app.setPath("userData", root);
app.setActivationPolicy?.("accessory");
app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false, width: 480, height: 560, webPreferences: {
    preload: fileURLToPath(new URL("dist-electron/preload/index.bundle.js", desktop)),
    contextIsolation: true, sandbox: true, nodeIntegration: false,
  } });
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.webContents.on("will-navigate", event => event.preventDefault());

  const sessionId = "fixture", requestId = "first";
  const ctx = { localDesktop: true, deviceId: "local-desktop", connectionId: "fixture", onClose() {} };
  const id = "a".repeat(64), name = "酷狗音乐";
  const grants = new ApplicationGrants(root);
  const broker = new HostApprovalBroker();
  const provider = Object.assign(new FakeComputerUseProvider(), {
    permissions: async () => ({ accessibility: true, screenRecording: true }),
    resolveApplication: async () => ({ id, name, windows: [], needsOpen: true }),
    openApplication: async () => {
      opens++;
      return { id, name, windows: [{ id: "1".repeat(128), title: "Fixture" }] };
    },
  });
  const commits = [];
  const select = provider.select.bind(provider);
  provider.select = async options => ({
    ...await select(options), title: name,
    prepareDirect: async ({ action }) => ({
      canGuide: action.action === "click",
      async commit(choice) { commits.push(choice); },
    }),
  });
  const host = new HostComputerUse(provider, {}, () => true, () => true, new ApplicationApprovals(grants), async () => true);
  const methods = new Map();
  computerUsePlugin.apply({ computerUse: host, approvals: broker }, {
    add(method, _version, run) { methods.set(method, run); return () => methods.delete(method); },
    ownMethods() {},
  });
  let legacy = false, opens = 0, prompts = 0;
  const decisions = [];
  registerDirect({
    handle(spec, handler) {
      if (![computerUse.applicationRequest.channel, computerUse.decideApplication.channel].includes(spec.channel)) return;
      ipcMain.handle(spec.channel, (event, input) => {
        assert.equal(event.sender, win.webContents);
        assert.equal(IPC_INPUT_GUARDS.get(spec.channel)(input), null);
        return handler(input);
      });
    },
  }, {
    request(method, input) {
      assert.equal(input.sessionId, sessionId);
      assert.equal(input.requestId, requestId);
      if (method === "computerUse.decideApplication") decisions.push(input.decision);
      if (!legacy) return methods.get(method)(input, ctx);
      // Replay the previous Host contract. An "always" here caused the original incident.
      if (method === "computerUse.applicationRequest")
        return { name, purpose: "打开测试应用", windows: [], alreadyAllowed: false, needsOpen: true };
      assert.deepEqual(input, { sessionId, requestId, decision: "open" });
      return { ok: true };
    },
  }, {}, root);

  async function turn(systemInput = false) {
    const run = { sessionId, agentRunId: "run", taskId: "task", signal: AbortSignal.timeout(15000), main: true };
    host.admit(ctx, sessionId)(run.taskId);
    return host.scope.run(run, async () => {
      host.scope.request({ ...run, mode: "agent", routeId: "default", model: "fixture" });
      const args = { action: "screenshot", application: name, purpose: "打开测试应用" };
      const call = { ...run, args, name: "computer_use", pluginId: "actspace.computer-use", callId: "call",
        mode: () => "default",
        async review({ signal, onRequest, manualOnly }) {
          assert.equal(manualOnly, true);
          prompts++;
          onRequest(requestId);
          const decision = await broker.requestApproval({ requestId, sessionId, pluginId: call.pluginId,
            toolName: call.name, expiresAt: new Date(Date.now() + 15000).toISOString(), supportedLifetimes: ["once"] }, signal);
          return decision.kind === "once" ? "manual" : "deny";
        },
      };
      const execute = async request => host.scope.invoke(request, () => host.port.execute(request, request.args));
      const first = await execute(call);
      if (!systemInput) return first;
      assert.ok(first.ok);
      const click = { action: "click", x: 8, y: 9 };
      const attempted = await execute({ ...call, callId: "independent", args: { ...click, frameId: first.frame.frameId } });
      assert.ok(attempted.ok);
      return execute({ ...call, callId: "direct", args: { ...click, frameId: attempted.frame.frameId, requestDirect: true } });
    });
  }

  // Only visible to the Playwright driver in this isolated main process.
  globalThis.approvalFixture = {
    async show(scenario) {
      legacy = scenario === "legacy";
      if (!legacy) {
        const ready = Promise.withResolvers();
        const unsubscribe = broker.subscribe(() => ready.resolve());
        commits.length = 0;
        this.result = turn(scenario.startsWith("direct-"));
        try { await Promise.race([ready.promise, this.result.then(() => assert.fail("missing approval"))]); }
        finally { unsubscribe(); }
        assert.equal(commits.length, 0);
      }
      await win.loadFile(join(root, "card.html"), { query: { scenario } });
    },
    async verify(scenario) {
      if (scenario === "legacy") assert.deepEqual(decisions, ["open"]);
      if (scenario === "deny") {
        assert.equal((await this.result).ok, false);
        assert.deepEqual([opens, provider.selections, prompts], [0, 0, 1]);
        assert.deepEqual(decisions, ["open", "deny"]);
      }
      if (scenario === "allow") {
        assert.equal((await this.result).ok, true);
        assert.deepEqual([opens, provider.selections, prompts], [1, 1, 2]);
        assert.equal((await turn()).ok, true);
        assert.deepEqual([opens, provider.selections, prompts], [2, 2, 2]);
        assert.deepEqual(decisions, ["open", "deny", "always"]);
      }
      if (scenario.startsWith("direct-")) {
        const result = await this.result;
        const choice = scenario === "direct-guide" ? "guide" : scenario === "direct-deny" ? "deny" : "direct-once";
        assert.equal(decisions.at(-1), choice);
        assert.equal(result.ok, choice !== "deny");
        assert.equal(result.delivery, choice === "direct-once" ? "sent" : "not_sent");
        assert.deepEqual(commits, choice === "deny" ? [] : [choice]);
        if (choice === "guide") assert.equal(result.guided, true);
      }
      assert.equal(await grants.has(id), scenario === "allow" || scenario.startsWith("direct-"));
      assert.equal(broker.list().length, 0);
    },
  };
  await win.loadURL("about:blank");
}).catch(error => { console.error(error); app.exit(1); });
