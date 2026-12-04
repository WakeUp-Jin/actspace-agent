# @actspace/agent-host

Standalone Host transport and Node adapters. Deployment and operation are described in the
[Host guide](../../../docs/design-docs/agent-plugin-runtime/agent-host-guide.md).

The Cordis application plugin publishes `host.application` only with the remote
Host marker. It delegates domain operations to `@actspace/agent-service` and does
not own another scheduler. The gateway owns connections, authentication and
subscriptions. Disconnecting a socket never cancels an Agent Run.

Errors on the wire come in three kinds. A `HostError` is a domain refusal: code
-32000 with `data.kind`. A `HostRequestError` means the caller sent something
wrong (malformed request -32600, unknown method -32601, invalid parameters
-32602) and its message goes back as written, so throw it for every parameter
check. Anything else, including a plain `TypeError`, is a Host fault: the device
gets -32603 `Host operation failed` and the detail goes to the Host log only.

`artifacts.read` reads only the requested range. The whole-file digest check is
remembered per file version (`verified-content.ts`), so a chunked download hashes
the file once instead of once per chunk. `uploads.begin` counts a device's staged
bytes from memory; only startup and the periodic cleanup read every upload's state.

A Host with no model configured (`providers: []`) is a hand: `host.describe` reports `role: "hand"`,
`sessions.create` and `tasks.submit` answer `NO_MODEL_CONFIGURED`, and the `hand.*` methods
(`hand.tools`, `hand.evaluate`, `hand.call`, `hand.cancel`, `hand.result`; types in
`@actspace/shared/host-protocol`) serve the main Harness's tools to a desktop. `hand.service` is
the Cordis service from `@actspace/hand-service`, passed in through `HostRuntime.hand` and typed here
as `HostHandPort`, so this package does not depend on it. The device id comes from the connection's
authentication; a hand session never shows in `sessions.list`. `sessions.panel` returns the
sub-agent, background-task or context panel of a session. `hand-tools-changed` goes out on the host
topic when the tool list changes.

`sessions.create` takes `workspaceId` and optional `sessionId`, `agentForm` and `agentId`. With `agentId` the new
session belongs to that Agent: the Host writes the first `session/agent-set` as the session is created (the sixth
`createMainSession` argument, ownership), so the session runs that Agent's harness. Without it the session is a base
session and runs the official one. An `agentId` that is not in the roster fails with `NOT_FOUND` and names the id (it
never falls back to a base session); a Host booted without a roster service (`HostRuntime.agents`) refuses any `agentId`.

Pairing codes are 8 characters from an alphabet without `0 O 1 I L`, valid 10 minutes, one use, and
void after 5 wrong entries (`auth.ts`). The Host listens on plain `ws://`; TLS stays optional.
Without a model, `config.ts` accepts `providers: []` and no `defaultModel`; `hostName`,
`hand.permissionCeiling` and `plugins.enable` / `plugins.disable` are optional.

`node-ports` contains shared CLI/Host LLM, tool and artifact adapters; the CJS
entry keeps the existing CLI compatible. Host bootstrap lives in the CLI launcher
to avoid an agent-host -> Runtime dependency cycle.

`assertWorkspacesUsableInSandbox` (node-ports) is called by `host check` and `host serve`: a
configured workspace that contains or sits inside a path the tool sandbox keeps unreadable
(for example the home directory, which holds `~/.ssh`) stops startup with a message naming
the workspace and the paths, because every command there would fail. It reads the list from
the sandbox template, not from a copy.

Tests: `pnpm --filter @actspace/agent-host test`.
Real isolated process fixture: `node --test scripts/test/host-process.test.mjs`
after building Runtime and CLI. It uses an explicit mock model.
