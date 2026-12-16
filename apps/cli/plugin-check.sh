#!/bin/sh
set -eu
# Desktop 的宿主进程用 Electron，独立服务用 Node。
export ELECTRON_RUN_AS_NODE=1
exec "${ACTSPACE_PLUGIN_CHECK_NODE:-node}" "$(dirname "$0")/dist/cli.js" check "$@"
