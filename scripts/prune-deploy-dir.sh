#!/usr/bin/env bash
# 清理打包目录：删名叫 test 的目录，删 .map 和声明文件（.d.ts、.d.mts）。
# 运行时包随应用发布的三个目录（dist/plugin-sources、dist/package-sources、dist/plugin-types）原样保留：
# Agent 复制内置插件、阅读内部包源码、对插件做类型检查都要用它们（设计 13 的 6.3）。
# 注意：不能用 `-delete`，它隐含 `-depth`，会让 `-prune` 失效。
set -euo pipefail

dir="${1:?usage: prune-deploy-dir.sh <deploy dir>}"
keep=( -type d \( -path "*/dist/plugin-sources" -o -path "*/dist/package-sources" -o -path "*/dist/plugin-types" \) -prune )

find "${dir}" \( "${keep[@]}" \) -o -type d -name test -prune -exec rm -rf {} +
find "${dir}" \( "${keep[@]}" \) -o -type f \( -name "*.map" -o -name "*.d.ts" -o -name "*.d.mts" \) -exec rm -f {} +
