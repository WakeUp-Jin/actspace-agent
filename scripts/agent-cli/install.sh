#!/bin/sh
# Linux bootstrap. Source with ACTSPACE_INSTALL_LIBRARY=1 for the isolated contract tests.
set -eu
ACTSPACE_PACKAGE_DEFAULT='@actspace/agent-cli'

fail() { echo "ActSpace: $*" >&2; exit 1; }
check_home() {
  case $1 in
    *' '*|*'
'*) fail 'HOME containing spaces or newlines is unsupported.' ;;
  esac
}
fetch() { curl -fsSL --retry 3 "$1" -o "$2"; }
latest_version() {
  sed -n 's/.*"version"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' "$1" | head -n 1
}
node_version() {
  tr '{' '\n' < "$1" | sed -n 's/.*"version"[[:space:]]*:[[:space:]]*"\(v22\.[0-9]*\.[0-9]*\)".*/\1/p' | sort -Vr | head -n 1
}
verify_node() {
  (cd "$1"; awk -v file="$2" '$2 == file || $2 == "*" file { print }' SHASUMS256.txt > selected.sha256
    [ -s selected.sha256 ] || fail "No Node checksum for $2"
    sha256sum -c selected.sha256)
}
service_file() {
  check_home "$1"
  # systemd expands percent specifiers even inside quotes.
  service_home=$(printf '%s' "$1" | sed 's/%/%%/g; s/\\/\\\\/g; s/"/\\"/g')
  cat <<UNIT
[Unit]
Description=ActSpace Agent
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
Environment="HOME=$service_home"
Environment="PATH=$service_home/.actspace/runtime/current/bin:/usr/local/bin:/usr/bin:/bin"
WorkingDirectory=$service_home
ExecStart="$service_home/.actspace/runtime/current/bin/node" "$service_home/.actspace/node_modules/$2/bin/actspace-agent" host serve --systemd --config "$service_home/.actspace/host.json"
Restart=always
RestartSec=3
TimeoutStopSec=120

[Install]
WantedBy=$3
UNIT
}
prepare_user_service() {
  [ "$(id -u)" != 0 ] || return 0
  service_user=$(id -un)
  if [ "$(loginctl show-user "$service_user" -p Linger)" != Linger=yes ]; then
    if ! loginctl enable-linger "$service_user" 2>/dev/null; then
      if ! command -v sudo >/dev/null 2>&1 || ! sudo -n loginctl enable-linger "$service_user" 2>/dev/null; then
        {
          echo "Cannot enable linger for $service_user."
          echo "Run on the server:  sudo loginctl enable-linger $service_user"
          if [ -n "${ACTSPACE_SSH_ALIAS:-}" ]; then
            echo "Then run again:     pnpm deploy:dev:agent $ACTSPACE_SSH_ALIAS --skip-build"
          else
            echo 'Then rerun the installer.'
          fi
        } >&2
        exit 1
      fi
    fi
  fi
  if [ -z "${XDG_RUNTIME_DIR:-}" ]; then
    XDG_RUNTIME_DIR="/run/user/$(id -u)"
    export XDG_RUNTIME_DIR
  fi
}
install_agent() {
  check_home "$HOME"
  [ "$(uname -s)" = Linux ] || fail 'Only Linux with glibc is supported.'
  [ ! -f /etc/alpine-release ] || fail 'Alpine/musl is unsupported; use a glibc Linux distribution.'
  getconf GNU_LIBC_VERSION >/dev/null 2>&1 || fail 'musl is unsupported; glibc is required.'
  case $(uname -m) in x86_64) arch=x64 ;; aarch64|arm64) arch=arm64 ;; *) fail 'Only Linux x64 and arm64 are supported.' ;; esac
  for tool in curl tar sha256sum awk sed sort systemctl; do command -v "$tool" >/dev/null || fail "Required command: $tool"; done
  prepare_user_service
  registry=${ACTSPACE_REGISTRY:-https://registry.npmmirror.com}
  registry=${registry%/}
  package=$ACTSPACE_PACKAGE_DEFAULT
  work=$(mktemp -d)
  trap 'rm -rf "$work"' EXIT HUP INT TERM
  if [ -n "${ACTSPACE_PACKAGE_DIR:-}" ]; then
    ACTSPACE_PACKAGE_DIR=$(cd "$ACTSPACE_PACKAGE_DIR" && pwd) || fail 'Package directory does not exist.'
    set -- "$ACTSPACE_PACKAGE_DIR"/agent-cli-[0-9]*.tgz
    [ "$#" -eq 1 ] && [ -f "$1" ] || fail 'Package directory must contain exactly one agent-cli-<version>.tgz.'
    main_package=$1
    version=${main_package##*/agent-cli-}
    version=${version%.tgz}
    platform_package="$ACTSPACE_PACKAGE_DIR/agent-cli-linux-$arch-$version.tgz"
    [ -f "$platform_package" ] || fail "Missing platform package: $platform_package"
  else
    fetch "$registry/$package/latest" "$work/latest.json"
    version=$(latest_version "$work/latest.json")
  fi
  printf '%s\n' "$version" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$' || fail 'Registry returned an invalid latest version.'
  node_mirror=https://cdn.npmmirror.com/binaries/node
  fetch "$node_mirror/index.json" "$work/node-index.json"
  node_release=$(node_version "$work/node-index.json")
  [ -n "$node_release" ] || fail 'Node mirror has no Node 22 release.'
  archive="node-$node_release-linux-$arch.tar.xz"
  fetch "$node_mirror/$node_release/$archive" "$work/$archive"
  fetch "$node_mirror/$node_release/SHASUMS256.txt" "$work/SHASUMS256.txt"
  verify_node "$work" "$archive" || fail 'Node checksum verification failed.'
  root="$HOME/.actspace"
  mkdir -p "$root/runtime" "$HOME/.local/bin"
  # Never overwrite the Node executable running `upgrade` (ETXTBSY on Linux).
  runtime_dir=$(mktemp -d "$root/runtime/node-$node_release-$arch-XXXXXX")
  tar -xJf "$work/$archive" -C "$runtime_dir" --strip-components=1
  ln -sfn "$runtime_dir" "$root/runtime/current"
  export PATH="$root/runtime/current/bin:$PATH"
  node="$root/runtime/current/bin/node"
  if [ -n "${ACTSPACE_PACKAGE_DIR:-}" ]; then
    set -- "$platform_package" "$main_package"
  else
    set -- "$package@$version"
  fi
  "$node" "$root/runtime/current/lib/node_modules/npm/bin/npm-cli.js" install --prefix "$root" --registry "$registry" --omit=dev --no-audit --no-fund "$@"
  cli="$root/node_modules/$package/bin/actspace-agent"
  # This wrapper guarantees the private Node even when the login PATH contains an older Node.
  cat > "$root/actspace-agent" <<LAUNCHER
#!/bin/sh
exec "$node" "$cli" "\$@"
LAUNCHER
  chmod 755 "$root/actspace-agent"
  ln -sfn "$root/actspace-agent" "$HOME/.local/bin/actspace-agent"
  [ -f "$root/host.json" ] || "$node" "$cli" host init --config "$root/host.json" --systemd
  if [ -n "${ACTSPACE_MODEL_KEY_FILE:-}" ]; then
    "$node" "$cli" model add --config "$root/host.json" --provider "${ACTSPACE_MODEL_PROVIDER:?}" \
      --type "${ACTSPACE_MODEL_TYPE:?}" --base-url "${ACTSPACE_MODEL_BASE_URL:?}" \
      --model "${ACTSPACE_MODEL_NAME:?}" --key-stdin < "$ACTSPACE_MODEL_KEY_FILE"
  fi
  if [ "$(id -u)" = 0 ]; then
    unit=/etc/systemd/system/actspace-agent.service
    service_file "$HOME" "$package" multi-user.target > "$unit"
    systemctl daemon-reload
    systemctl enable actspace-agent.service
    systemctl restart actspace-agent.service
  else
    mkdir -p "$HOME/.config/systemd/user"
    unit="$HOME/.config/systemd/user/actspace-agent.service"
    service_file "$HOME" "$package" default.target > "$unit"
    systemctl --user daemon-reload
    systemctl --user enable actspace-agent.service
    systemctl --user restart actspace-agent.service
  fi
  attempts=0
  until "$node" "$cli" status > "$work/status.json" 2>/dev/null; do
    attempts=$((attempts + 1))
    [ "$attempts" -lt 30 ] || fail 'Service did not become ready; inspect journalctl -u actspace-agent (add --user for a user service).'
    sleep 1
  done
  echo "ActSpace Agent $version installed. Command: $HOME/.local/bin/actspace-agent"
  "$node" -e 'const c=require(process.argv[1]), status=require(process.argv[2]); console.log("Mode: "+status.role); console.log("Workspace: "+c.workspaces.map(w=>w.path).join(", "))' "$root/host.json" "$work/status.json"
  set --
  [ -z "${ACTSPACE_PAIR_ADDRESS:-}" ] || set -- "$@" --address "$ACTSPACE_PAIR_ADDRESS"
  [ -z "${ACTSPACE_SSH_ALIAS:-}" ] || set -- "$@" --ssh-alias "$ACTSPACE_SSH_ALIAS"
  "$node" "$cli" pair "$@"
  if [ -z "${ACTSPACE_PAIR_ADDRESS:-}" ]; then
    echo 'Cloud public IP differs from the network interface? Run actspace-agent pair --address YOUR_PUBLIC_IP.'
  fi
}
if [ "${ACTSPACE_INSTALL_LIBRARY:-0}" != 1 ]; then install_agent "$@"; fi
