#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/../../.."
if [[ "$(uname -s)" != Darwin ]]; then
  echo 'Computer Use regression requires macOS 15.2+ and Swift 6.' >&2
  exit 1
fi
if [[ "${1:-}" != --built ]]; then
  pnpm build:deps
  pnpm --filter @actspace/desktop build:electron
fi
pnpm --filter './packages/computer-use/*' --no-bail test
pnpm --filter @actspace/shared --filter @actspace/agent-host test computer-use
pnpm --filter @actspace/desktop test computer-use ipc-guards

native=packages/computer-use/computer-use-macos/native
args=(--package-path "$native" --enable-swift-testing --disable-xctest)
# Command Line Tools ships Testing.framework outside the SDK search path.
dev="$(xcode-select -p)/Library/Developer"
if [[ -d "$dev/Frameworks/Testing.framework" ]]; then
  args+=(-Xswiftc "-F$dev/Frameworks" -Xlinker "-F$dev/Frameworks"
    -Xlinker -rpath -Xlinker "$dev/Frameworks" -Xlinker -rpath -Xlinker "$dev/usr/lib")
fi
swift test "${args[@]}"
node scripts/acceptance/computer-use/approval.mjs
