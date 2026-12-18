#!/usr/bin/env bash
set -euo pipefail

# Ubuntu restricts unprivileged user namespaces. Let Chromium create its
# sandbox only for the tested executable, without changing the runner sysctl.
if [[ $(cat /proc/sys/kernel/apparmor_restrict_unprivileged_userns 2>/dev/null || true) == 1 ]]; then
  case "$1" in
    source)
      # Requiring Electron on a cold runner also prints download progress.
      # Resolve the pnpm symlink before the first launch downloads dist/.
      executable=$(realpath -m apps/desktop/node_modules/electron/dist/electron)
      if [[ ! $executable =~ ^/[a-zA-Z0-9_./@+-]+/electron/dist/electron$ ]]; then
        echo "Unexpected Electron executable path: $executable" >&2
        exit 1
      fi
      ;;
    archive)
      export TMPDIR
      TMPDIR=$(mktemp -d /tmp/actspace-ci.XXXXXXXX)
      executable="$TMPDIR/actspace-??????/actspace"
      ;;
    *) exit 2 ;;
  esac
  profile="abi <abi/4.0>,
profile actspace-ci \"$executable\" flags=(unconfined) {
  userns,
}"
  sudo apparmor_parser -a <<< "$profile"
  trap 'sudo apparmor_parser -R <<< "$profile"' EXIT
fi
shift
xvfb-run -a "$@"
