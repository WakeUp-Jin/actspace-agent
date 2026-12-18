# browser-bridge

`browser-bridge` is the Browser Use / Agent Browser Bridge plugin for actspace external capabilities. It exposes a self-describing `abb` CLI, a Chrome Native Messaging host, a local RPC broker, a Chrome extension backend, and a shared protocol package.

This plugin is a **host-bridge plugin**. Browser control requires Chrome Native Messaging, a local socket, and extension permissions, so it remains a Host capability rather than an in-process Cordis code plugin.

## Layout

```text
browser-bridge/
├── apps/
│   ├── cli/                 # abb CLI, native host, local RPC broker
│   └── chrome-extension/    # Chrome extension backend
├── packages/
│   └── protocol/            # Go protocol contracts and frame helpers
├── docs/
│   ├── design-docs/         # design and implementation alignment notes
│   └── releases/            # readiness notes
├── skill/                   # distributable Agent skill wrapper
└── build.sh                 # builds skill/scripts/abb
```

## Build

```sh
./browser-bridge/build.sh
```

From the repository root, this also works:

```sh
./scripts/build.sh browser-bridge
```

The build writes the `abb` binary to `browser-bridge/skill/scripts/abb`.

On Windows the desktop source build runs Go directly and installs a tested `abb.exe`. From `browser-bridge/`, use `go build -o <output-dir>/abb.exe ./apps/cli` and `go test ./packages/protocol/... ./apps/cli/...`. The packaged app includes the helper, extension and licenses. It needs neither Go nor Bash to connect.

## Windows connection

Start the connection from ActSpace. The helper places the manifest in `%LOCALAPPDATA%\AgentBrowserBridge\NativeMessagingHosts` and registers its absolute path under `HKCU\Software\Google\Chrome\NativeMessagingHosts\com.agent_browser_bridge.host`. An existing registration for another source stops the operation. Follow the app instructions to load the unpacked extension in Chrome and review its permissions. Disconnecting stops tool calls and keeps the installation for later use.

Each host has a local named pipe restricted to its user. The helper verifies the owner and access list before reporting a candidate. ActSpace checks the running versions, instance ID and read-only tab probe. To switch profiles, click the extension in the target profile when prompted.

For isolated tests, set both `ABB_SUPPORT_DIR` and `ABB_CHROME_MANIFEST_PATH` to temporary locations. Either override or the install command's `--manifest-path` selects standalone installation without registry writes. The packaged Windows test uses synthetic extension frames and real pipes.

## Local Checks

```sh
cd browser-bridge
GOCACHE=/private/tmp/abb-go-cache go test ./packages/protocol/... ./apps/cli/...
node --check apps/chrome-extension/src/background.js
```

## Manual Chrome Validation

After loading the unpacked Chrome extension and installing the Native Messaging host, run the readiness checklist in:

- `docs/releases/browser-bridge-phase1-to-phase6-readiness.md`

The current code has the extension backend command surface implemented, but final readiness still depends on real Chrome profile validation.

## Source Migration

This plugin was migrated from the standalone `agent-browser-bridge` repository. Keep that repository as historical source context until this plugin path has been fully validated and adopted by actspace-agent.
