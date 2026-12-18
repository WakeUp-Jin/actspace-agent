export const CHECK_SCRIPT_PATH = "scripts/check.sh";
export const CHECK_SCRIPT = `#!/bin/sh
set -eu
if [ -z "\${ACTSPACE_PLUGIN_CHECK:-}" ]; then
  echo "未设置 ACTSPACE_PLUGIN_CHECK。" >&2
  exit 2
fi
worktree=$(CDPATH= cd -P "$(dirname "$0")/.." && pwd)
"$ACTSPACE_PLUGIN_CHECK" --worktree "$worktree" "$@"
`;
