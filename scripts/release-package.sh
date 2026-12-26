#!/usr/bin/env bash

set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
dist_dir="${repo_root}/dist"
desktop_dir="${repo_root}/apps/desktop"
desktop_pkg="${desktop_dir}/package.json"
desktop_resources_dir="${desktop_dir}/resources"
artifact_root="${dist_dir}/desktop"
deploy_dir="${dist_dir}/desktop-app"
electron_runtime_dir="${desktop_dir}/node_modules/electron/dist"
mac_codesign_identity="${ACTSPACE_MAC_CODESIGN_IDENTITY:-}"
mac_notarize="${ACTSPACE_MAC_NOTARIZE:-false}"
mac_ad_hoc_sign="${ACTSPACE_MAC_ADHOC_SIGN:-false}"
signed=false
notarized=false
signature="none"
packaging="portable-electron-archive"

is_truthy() {
  case "$(printf "%s" "${1:-}" | tr '[:upper:]' '[:lower:]')" in
    1 | true | yes | on)
      return 0
      ;;
    *)
      return 1
      ;;
  esac
}

# Timestamped phase markers so a slow or stuck CI run shows which phase it is in.
phase() {
  echo "[release-package $(date -u +%H:%M:%S)] $*" >&2
}

require_env() {
  local name="$1"
  if [[ -z "${!name:-}" ]]; then
    echo "Missing required environment variable: ${name}" >&2
    exit 1
  fi
}

platform="$(uname -s | tr '[:upper:]' '[:lower:]')"
case "${platform}" in
  mingw* | msys* | cygwin*)
    # Git Bash on Windows (also what GitHub's windows runners use for `shell: bash`).
    platform="windows"
    ;;
esac
arch="$(uname -m)"
case "${arch}" in
  arm64 | aarch64)
    artifact_arch="arm64"
    ;;
  x86_64 | amd64)
    artifact_arch="x64"
    ;;
  *)
    artifact_arch="${arch}"
    ;;
esac

# Windows users expect a zip; macOS and Linux keep the tar.gz.
artifact_extension="tar.gz"
if [[ "${platform}" == "windows" ]]; then
  artifact_extension="zip"
fi
artifact_name="actspace-desktop-${platform}-${artifact_arch}.${artifact_extension}"
artifact_path="${dist_dir}/${artifact_name}"
manifest_name="release-manifest-${platform}-${artifact_arch}.json"
dmg_name=""
dmg_path=""
dmg_manifest_value=null
dmg_size_bytes=null
app_name="$(node -e "const pkg=require(process.argv[1]); console.log(pkg.productName || pkg.name || 'actspace-desktop')" "${desktop_pkg}")"
app_version="$(node -e "const pkg=require(process.argv[1]); console.log(pkg.version || '0.0.0')" "${desktop_pkg}")"
app_bundle_name="${app_name}.app"
app_executable_name="$(printf "%s" "${app_name}" | tr -cd '[:alnum:]_-')"
if [[ -z "${app_executable_name}" ]]; then
  app_executable_name="actspace"
fi
generated_at="$(date -u +"%Y-%m-%dT%H:%M:%SZ")"
git_sha="${RELEASE_SHA:-${GITHUB_SHA:-$(git -C "${repo_root}" rev-parse HEAD 2>/dev/null || echo unknown)}}"

desktop_build=build
phase "check evaluation resources"
evaluation_cli_root="${ACTSPACE_EVALUATION_CLI_ROOT:-${repo_root}/artifacts/agent-cli-managed}"
# 外部提供的目录只读。macOS 本地更新在临时目录生成，避免下次更新复用旧源码打出的包。
if [[ -z "${ACTSPACE_EVALUATION_CLI_ROOT:-}" && ( "${platform}" == "darwin" || "${platform}" == "linux" ) &&
      ( ! -f "${evaluation_cli_root}/linux-arm64/actspace-agent.tar.gz" || ! -f "${evaluation_cli_root}/linux-x64/actspace-agent.tar.gz" ) ]]; then
  if [[ "${platform}" == "darwin" ]]; then
    evaluation_cli_root="$(mktemp -d "${TMPDIR:-/tmp}/actspace-evaluation.XXXXXXXX")"
    trap 'rm -rf "${evaluation_cli_root}"' EXIT
  fi
  phase "build portable evaluation CLI"
  pnpm package:agent-cli --out-dir "${evaluation_cli_root}/linux-${artifact_arch}" --linux-portable
  # package:agent-cli 已在本次打包中构建了 CLI 和全部传递依赖。
  desktop_build=build:after-cli
fi
node "${repo_root}/scripts/package-evaluation-resources.mjs" --check "${evaluation_cli_root}"

rm -rf "${dist_dir}"
mkdir -p "${artifact_root}"

phase "build desktop"
pnpm --filter @actspace/desktop "${desktop_build}"
phase "deploy production dependencies"
deploy_production_package() {
  local package="$1" destination="$2"
  local args=(--filter "${package}" --prod deploy --legacy)
  if [[ "${platform}" == "windows" ]]; then
    # Windows zips cannot preserve pnpm's junctions. Use plain files for both deployments.
    args+=(--config.node-linker=hoisted)
  fi
  if ! pnpm "${args[@]}" --offline "${destination}"; then
    echo "Offline deploy of ${package} failed; retrying with registry access." >&2
    # A failed deploy may leave a partial tree. Only clear this package's destination.
    rm -rf "${destination}"
    pnpm "${args[@]}" "${destination}"
  fi
}

deploy_production_package @actspace/desktop "${deploy_dir}"

phase "deploy independent Host service"
pnpm --filter @actspace/agent-cli build
deploy_production_package @actspace/agent-cli "${deploy_dir}/service"
chmod 755 "${deploy_dir}/service/plugin-check.sh"

phase "bundle actspace command"
pnpm --filter @actspace/actspace-cli build
mkdir -p "${deploy_dir}/actspace-cli"
cp -R "${repo_root}/packages/local-entrance/actspace-cli/bin" "${deploy_dir}/actspace-cli/bin"

phase "prepare evaluation resources"
node "${repo_root}/scripts/package-evaluation-resources.mjs" "${deploy_dir}" "${evaluation_cli_root}"
# The app installs Harbor itself with this pinned uv (never one on PATH). Downloads are pinned by sha256 in
# scripts/evaluation/uv-version.json, so a failure here fails the package.
phase "bundle uv"
case "${platform}-${artifact_arch}" in
  darwin-arm64) uv_target="darwin-arm64" ;;
  darwin-x64) uv_target="darwin-x64" ;;
  linux-x64) uv_target="linux-x64" ;;
  linux-arm64) uv_target="linux-arm64" ;;
  windows-x64) uv_target="win32-x64" ;;
  *)
    echo "No bundled uv for ${platform}-${artifact_arch}." >&2
    exit 1
    ;;
esac
uv_relative="evaluation/bin/uv"
if [[ "${platform}" == "windows" ]]; then
  uv_relative="evaluation/bin/uv.exe"
fi
node "${repo_root}/scripts/evaluation/fetch-uv.mjs" --target "${uv_target}" --out "${deploy_dir}/${uv_relative}"

phase "check provider proxy package"
node "${repo_root}/scripts/check-provider-proxy-package.mjs" "${deploy_dir}/service"
phase "build browser components"
node "${repo_root}/scripts/package-browser-components.mjs" "${deploy_dir}/browser-components"
# The tool sandbox only uses this bundled nono (never one on PATH); without it macOS falls back to Seatbelt and
# Linux bash needs approval, so a missing or unverified binary fails the package.
if [[ "${platform}" == "darwin" ]]; then
  phase "build computer use helper"
  node "${repo_root}/scripts/build-computer-use.mjs" "${deploy_dir}"
fi
nono_relative="sandbox-components/bin/nono"
if [[ "${platform}" == "darwin" || "${platform}" == "linux" ]]; then
  node "${repo_root}/scripts/sandbox/fetch-nono.mjs" --out "${deploy_dir}/${nono_relative}"
elif [[ "${platform}" == "windows" ]]; then
  phase "prepare Windows search tools"
  node "${repo_root}/scripts/agent-cli/fetch-ripgrep.mjs" "${deploy_dir}/service/bin/rg.exe"
  phase "prepare Windows sandbox"
  node "${repo_root}/scripts/prepare-windows-sandbox.mjs"
  node "${repo_root}/scripts/prepare-appcontainer.mjs"
  test -s "${dist_dir}/sandbox-components/win32-x64/appcontainer.exe"
  test -s "${dist_dir}/sandbox-components/win32-x64/appcontainer.exe.sha256"
  test -s "${dist_dir}/sandbox-components/win32-x64/wxc-exec.exe"
  test -s "${dist_dir}/sandbox-components/win32-x64/LICENSE.md"
  mkdir -p "${deploy_dir}/sandbox-components"
  cp -R "${dist_dir}/sandbox-components/win32-x64" "${deploy_dir}/sandbox-components/"
fi
# The bundled Python the bash tool exposes as `actspace-python` (core layer; the data extension downloads on demand).
# Downloads are pinned by sha256 in packages/shell/python-runtime/lock.json, so a failure here fails the package.
phase "prepare python runtime"
python_runtime_relative="runtime/python"
case "${platform}-${artifact_arch}" in
  darwin-arm64) python_runtime_target="mac-arm64" ;;
  darwin-x64) python_runtime_target="mac-x64" ;;
  linux-x64) python_runtime_target="linux-x64" ;;
  linux-arm64) python_runtime_target="linux-arm64" ;;
  windows-x64) python_runtime_target="win-x64" ;;
  *)
    echo "No bundled Python runtime for ${platform}-${artifact_arch}." >&2
    exit 1
    ;;
esac
node "${repo_root}/scripts/python-runtime/prepare.mjs" --target "${python_runtime_target}" --output "${deploy_dir}/${python_runtime_relative}"

phase "prune deploy dir"
bash "${repo_root}/scripts/prune-deploy-dir.sh" "${deploy_dir}"
node "${repo_root}/scripts/check-desktop-runtime.mjs" "${deploy_dir}"
node "${repo_root}/scripts/verify-service-package.mjs" "${deploy_dir}/service"
if [[ ! -d "${electron_runtime_dir}" ]]; then
  # Since Electron 42 the npm package no longer downloads the binary in postinstall; requiring it
  # from the desktop package fetches the runtime for this platform on demand.
  phase "download electron runtime"
  (cd "${desktop_dir}" && node -e 'require("electron")')
fi
if [[ ! -d "${electron_runtime_dir}" ]]; then
  echo "Electron runtime not found at ${electron_runtime_dir}" >&2
  echo "Run 'pnpm --filter @actspace/desktop exec install-electron' before packaging release assets." >&2
  exit 1
fi

phase "assemble ${platform} application"
case "${platform}" in
  darwin)
    runtime_app="${electron_runtime_dir}/Electron.app"
    packaged_app="${artifact_root}/${app_bundle_name}"
    if [[ ! -d "${runtime_app}" ]]; then
      echo "Electron.app not found at ${runtime_app}" >&2
      exit 1
    fi
    cp -R "${runtime_app}" "${packaged_app}"
    runtime_executable="${packaged_app}/Contents/MacOS/Electron"
    app_executable="${packaged_app}/Contents/MacOS/${app_executable_name}"
    if [[ "${app_executable_name}" != "Electron" && -f "${runtime_executable}" ]]; then
      mv "${runtime_executable}" "${app_executable}"
    fi
    mkdir -p "${packaged_app}/Contents/Resources"
    rm -rf "${packaged_app}/Contents/Resources/app"
    cp -R "${deploy_dir}" "${packaged_app}/Contents/Resources/app"
    if [[ -f "${desktop_resources_dir}/icon.icns" ]]; then
      cp "${desktop_resources_dir}/icon.icns" "${packaged_app}/Contents/Resources/icon.icns"
    fi
    if command -v /usr/libexec/PlistBuddy >/dev/null 2>&1; then
      /usr/libexec/PlistBuddy -c "Set :CFBundleName ${app_name}" "${packaged_app}/Contents/Info.plist" 2>/dev/null || true
      /usr/libexec/PlistBuddy -c "Set :CFBundleDisplayName ${app_name}" "${packaged_app}/Contents/Info.plist" 2>/dev/null || true
      /usr/libexec/PlistBuddy -c "Set :CFBundleIdentifier com.actspace.desktop" "${packaged_app}/Contents/Info.plist" 2>/dev/null || true
      /usr/libexec/PlistBuddy -c "Set :CFBundleExecutable ${app_executable_name}" "${packaged_app}/Contents/Info.plist" 2>/dev/null \
        || /usr/libexec/PlistBuddy -c "Add :CFBundleExecutable string ${app_executable_name}" "${packaged_app}/Contents/Info.plist" 2>/dev/null \
        || true
      # plist requires numeric versions. Keep the complete SemVer in package.json and the manifest.
      short_version="${app_version%%-*}"
      build_number="${GITHUB_RUN_NUMBER:-$(date -u +%s)}"
      /usr/libexec/PlistBuddy -c "Set :CFBundleShortVersionString ${short_version}" "${packaged_app}/Contents/Info.plist"
      /usr/libexec/PlistBuddy -c "Set :CFBundleVersion ${build_number}.${GITHUB_RUN_ATTEMPT:-1}" "${packaged_app}/Contents/Info.plist"
      /usr/libexec/PlistBuddy -c "Set :CFBundleIconFile icon.icns" "${packaged_app}/Contents/Info.plist" 2>/dev/null \
        || /usr/libexec/PlistBuddy -c "Add :CFBundleIconFile string icon.icns" "${packaged_app}/Contents/Info.plist" 2>/dev/null \
        || true
    fi
    packaged_service="${packaged_app}/Contents/Resources/app/service"
    node "${repo_root}/scripts/verify-service-package.mjs" "${packaged_service}"
    packaged_computer_use="${packaged_app}/Contents/Resources/app/computer-use/ActSpaceComputerUse"
    [[ -x "${packaged_computer_use}" ]] || { echo "Missing computer use helper." >&2; exit 1; }
    packaged_nono="${packaged_app}/Contents/Resources/app/${nono_relative}"
    packaged_python="${packaged_app}/Contents/Resources/app/${python_runtime_relative}"
    packaged_uv="${packaged_app}/Contents/Resources/app/${uv_relative}"
    if [[ -n "${mac_codesign_identity}" ]]; then
      # --deep does not reach loose executables under Resources.
      codesign --force --options runtime --timestamp --sign "${mac_codesign_identity}" "${packaged_computer_use}"
      codesign --force --options runtime --timestamp --sign "${mac_codesign_identity}" "${packaged_nono}"
      codesign --force --options runtime --timestamp --sign "${mac_codesign_identity}" "${packaged_uv}"
      # Likewise every Mach-O in the Python runtime: extension modules and dylibs first, then the interpreter with
      # the entitlements cffi / ctypes need under the hardened runtime.
      find "${packaged_python}" -type f \( -name "*.so" -o -name "*.dylib" \) -print0 \
        | xargs -0 codesign --force --options runtime --timestamp --sign "${mac_codesign_identity}"
      find "${packaged_python}/bin" -type f -perm +111 -print0 \
        | xargs -0 codesign --force --options runtime --timestamp --entitlements "${repo_root}/scripts/python-runtime/entitlements.plist" --sign "${mac_codesign_identity}"
      codesign --force --deep --options runtime --timestamp --sign "${mac_codesign_identity}" "${packaged_app}"
      codesign --verify --deep --strict --verbose=2 "${packaged_app}"
      signed=true
      signature="developer-id"
    elif is_truthy "${mac_ad_hoc_sign}"; then
      # Re-seal Electron's nested bundles. Keep the original nono signature in Resources.
      for component in "${packaged_app}"/Contents/Frameworks/*.framework "${packaged_app}"/Contents/Frameworks/*.app; do
        codesign --force --deep --sign - --timestamp=none "${component}"
      done
      codesign --force --sign - --timestamp=none "${app_executable}"
      codesign --force --sign - --timestamp=none "${packaged_app}"
      codesign --verify --no-strict --verbose=2 "${packaged_app}"
      signature="ad-hoc"
    else
      codesign --remove-signature "${packaged_app}" 2>/dev/null || true
    fi
    node "${repo_root}/scripts/verify-service-package.mjs" "${packaged_service}"
    node "${repo_root}/scripts/verify-browser-components.mjs" "${packaged_app}/Contents/Resources/app/browser-components"
    # Unsigned and ad-hoc packages keep the upstream Developer ID signature on nono.
    codesign --verify --strict --verbose=2 "${packaged_computer_use}"
    codesign --verify --strict --verbose=2 "${packaged_nono}"
    "${packaged_nono}" --version | grep -qx "nono $(node -p "require('${repo_root}/scripts/sandbox/nono-version.json').version")" \
      || { echo "Packaged nono does not report the pinned version." >&2; exit 1; }
    "${packaged_uv}" --version | grep -qE "^uv $(node -p "require('${repo_root}/scripts/evaluation/uv-version.json').version")( |$)" \
      || { echo "Packaged uv does not report the pinned version." >&2; exit 1; }
    node "${repo_root}/scripts/verify-python-runtime.mjs" "${packaged_python}"
    # The checks above run code inside the signed bundle; anything they wrote (a stray .pyc) breaks the seal.
    if [[ -n "${mac_codesign_identity}" ]] || is_truthy "${mac_ad_hoc_sign}"; then
      codesign --verify --deep --strict --verbose=2 "${packaged_app}"
    fi
    if is_truthy "${mac_notarize}"; then
      if [[ "${signed}" != "true" ]]; then
        echo "ACTSPACE_MAC_NOTARIZE=true requires ACTSPACE_MAC_CODESIGN_IDENTITY." >&2
        exit 1
      fi
      require_env APPLE_ID
      require_env APPLE_APP_SPECIFIC_PASSWORD
      require_env APPLE_TEAM_ID
      notary_archive="${dist_dir}/actspace-notary.zip"
      ditto -c -k --keepParent "${packaged_app}" "${notary_archive}"
      xcrun notarytool submit "${notary_archive}" \
        --apple-id "${APPLE_ID}" \
        --password "${APPLE_APP_SPECIFIC_PASSWORD}" \
        --team-id "${APPLE_TEAM_ID}" \
        --wait
      xcrun stapler staple "${packaged_app}"
      xcrun stapler validate "${packaged_app}"
      rm -f "${notary_archive}"
      notarized=true
    fi
    dmg_name="actspace-desktop-${platform}-${artifact_arch}.dmg"
    dmg_path="${dist_dir}/${dmg_name}"
    dmg_root="${dist_dir}/dmg-root"
    mkdir -p "${dmg_root}"
    cp -R "${packaged_app}" "${dmg_root}/${app_bundle_name}"
    ln -s /Applications "${dmg_root}/Applications"
    # GitHub 托管的 macOS runner 上 hdiutil 偶发 "Resource busy"（挂载点被 Spotlight / 杀毒扫描占住），
    # 重试几次即可，见 electron-builder#6110 等同类问题。
    dmg_attempt=1
    until hdiutil create -volname "${app_name}" -srcfolder "${dmg_root}" -ov -format UDZO "${dmg_path}"; do
      if (( dmg_attempt >= 5 )); then
        echo "hdiutil create failed after ${dmg_attempt} attempts" >&2
        exit 1
      fi
      dmg_attempt=$((dmg_attempt + 1))
      echo "hdiutil create failed; retrying (${dmg_attempt}/5) in 5s" >&2
      sleep 5
    done
    rm -rf "${dmg_root}"
    dmg_manifest_value="\"${dmg_name}\""
    dmg_size_bytes="$(wc -c < "${dmg_path}" | tr -d '[:space:]')"
    packaging="portable-electron-archive-and-macos-dmg"
    ;;
  linux)
    cp -R "${electron_runtime_dir}/." "${artifact_root}/"
    mv "${artifact_root}/electron" "${artifact_root}/actspace" 2>/dev/null || true
    mkdir -p "${artifact_root}/resources"
    cp -R "${deploy_dir}" "${artifact_root}/resources/app"
    node "${repo_root}/scripts/verify-service-package.mjs" "${artifact_root}/resources/app/service"
    node "${repo_root}/scripts/verify-python-runtime.mjs" "${artifact_root}/resources/app/${python_runtime_relative}"
    "${artifact_root}/resources/app/${uv_relative}" --version | grep -qE "^uv $(node -p "require('${repo_root}/scripts/evaluation/uv-version.json').version")( |$)" \
      || { echo "Packaged uv does not report the pinned version." >&2; exit 1; }
    ;;
  windows)
    if [[ ! -f "${electron_runtime_dir}/electron.exe" ]]; then
      echo "electron.exe not found at ${electron_runtime_dir}" >&2
      exit 1
    fi
    cp -R "${electron_runtime_dir}/." "${artifact_root}/"
    # Portable layout: <app>.exe next to Electron's DLLs, app code under resources/app. No installer, no icon
    # patching and no Authenticode signature yet; SmartScreen will warn on first launch.
    mv "${artifact_root}/electron.exe" "${artifact_root}/${app_executable_name}.exe"
    mkdir -p "${artifact_root}/resources"
    cp -R "${deploy_dir}" "${artifact_root}/resources/app"
    node "${repo_root}/scripts/verify-service-package.mjs" "${artifact_root}/resources/app/service"
    node "${repo_root}/scripts/verify-browser-components.mjs" "${artifact_root}/resources/app/browser-components"
    node "${repo_root}/scripts/verify-python-runtime.mjs" "${artifact_root}/resources/app/${python_runtime_relative}"
    # Windows packages can be built on a machine that cannot run the binary, so only check that it is there.
    [[ -f "${artifact_root}/resources/app/${uv_relative}" ]] \
      || { echo "Packaged uv.exe is missing." >&2; exit 1; }
    # Fail fast instead of letting the archiver chase links; .bin shims are plain .cmd files on Windows.
    if leftover_link="$(find "${artifact_root}" -type l -print -quit)" && [[ -n "${leftover_link}" ]]; then
      echo "Windows package must not contain symlinks or junctions, found: ${leftover_link}" >&2
      exit 1
    fi
    ;;
  *)
    echo "Unsupported release packaging platform: ${platform}" >&2
    exit 1
    ;;
esac

phase "archive ${artifact_name}"
if [[ "${artifact_extension}" == "zip" ]]; then
  # Both tools get native Windows paths so MSYS path mangling can't bite. PowerShell's Compress-Archive is
  # deliberately not a fallback: on a 20k-file tree it runs for the better part of an hour.
  artifact_root_win="$(cygpath -w "${artifact_root}")"
  artifact_path_win="$(cygpath -w "${artifact_path}")"
  windows_tar="$(cygpath -u "${SYSTEMROOT:-C:/Windows}")/System32/tar.exe"
  if command -v 7z >/dev/null 2>&1; then
    phase "archive via 7z"
    7z a -tzip -bsp0 "${artifact_path_win}" "${artifact_root_win}\\*"
  elif [[ -x "${windows_tar}" ]]; then
    # Windows 10+ ships bsdtar; -a picks the zip format from the extension.
    phase "archive via bsdtar"
    "${windows_tar}" -a -c -f "${artifact_path_win}" -C "${artifact_root_win}" .
  else
    echo "Neither 7z nor the Windows bsdtar is available to create ${artifact_name}." >&2
    exit 1
  fi
else
  tar -czf "${artifact_path}" -C "${artifact_root}" .
fi

phase "write ${manifest_name}"
artifact_size_bytes="$(wc -c < "${artifact_path}" | tr -d '[:space:]')"
cat > "${dist_dir}/${manifest_name}" <<EOF
{
  "repository": "${GITHUB_REPOSITORY:-local}",
  "git_sha": "${git_sha}",
  "generated_at_utc": "${generated_at}",
  "application": "${app_name}",
  "version": "${app_version}",
  "platform": "${platform}",
  "arch": "${artifact_arch}",
  "artifact": "${artifact_name}",
  "artifact_size_bytes": ${artifact_size_bytes},
  "dmg_artifact": ${dmg_manifest_value},
  "dmg_artifact_size_bytes": ${dmg_size_bytes},
  "signed": ${signed},
  "notarized": ${notarized},
  "signature": "${signature}",
  "packaging": "${packaging}"
}
EOF

echo "${artifact_path}"
