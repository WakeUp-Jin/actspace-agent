#!/usr/bin/env bash
set -euo pipefail

# Ubuntu restricts unprivileged user namespaces. Let Chromium create its
# sandbox only for the tested executable, without changing the runner sysctl.
if [[ $(cat /proc/sys/kernel/apparmor_restrict_unprivileged_userns 2>/dev/null || true) == 1 ]]; then
  case "$1" in
    source)
      executable=$(node -p 'require("node:module").createRequire(process.cwd() + "/apps/desktop/package.json")("electron")')
      [[ $executable =~ ^/[a-zA-Z0-9_./@+-]+/electron/dist/electron$ ]]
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
