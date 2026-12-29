#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/../../.."
source_dir=packages/computer-use/computer-use-macos/native/Sources/ActSpaceComputerUse
test_dir=scripts/acceptance/computer-use/regression
work="$(mktemp -d "${TMPDIR:-/tmp}/actspace-visual.XXXXXX")"
trap 'rm -rf "$work"' EXIT
files=()
for file in "$source_dir"/*.swift; do
  [[ "${file##*/}" == main.swift ]] || files+=("$file")
done
swiftc -swift-version 5 -parse-as-library "${files[@]}" "$test_dir"/{Target,Live}.swift -o "$work/Live"
mkdir -p artifacts/acceptance/computer-use
evidence="$(mktemp -d artifacts/acceptance/computer-use/live.XXXXXX)"
echo "Evidence in $evidence"
(cd "$evidence" && "$work/Live" | tee checks.log)
node "$test_dir/report.mjs" "$evidence"
