#!/usr/bin/env bash
# Builds the Claude Code plugin into an empty directory, ready to install or publish.
#   plugin/build.sh <output directory>
# An installed plugin is a copy of that directory and nothing else, so `room` is bundled into one file.
set -euo pipefail

out="${1:?usage: plugin/build.sh <output directory>}"
repo="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)"

mkdir -p "$out"
if [ -n "$(ls -A "$out")" ]; then
  echo "refusing to build into $out: it is not empty" >&2
  exit 1
fi
out="$(cd -- "$out" && pwd -P)"

cp -R "$repo/plugin/.claude-plugin" "$repo/plugin/monitors" "$repo/plugin/bin" "$repo/plugin/lib" "$repo/plugin/skills" "$out/"
cp "$repo/LICENSE" "$out/"

cd "$repo"
npm run build -w @greenroom/client
npx --no-install esbuild src/room/src/cli.ts --bundle --platform=node --target=node22 --format=esm \
  --external:ws --legal-comments=none --outfile="$out/lib/room.mjs"
# The client's socket needs ws and `room` never opens one, so the bundle must not ask for it.
if grep -qE 'from *"ws"|require\("ws"\)' "$out/lib/room.mjs"; then
  echo "the bundle asks for ws, which an installed plugin does not have" >&2
  exit 1
fi
echo "built the plugin in $out"
