#!/usr/bin/env bash
set -euo pipefail
# Use only the trusted action's source and lockfile. Never run npm in the target.
workspace=$(realpath "$GITHUB_WORKSPACE")
target=$(realpath -- "$workspace/$TARGET")
[[ "$target" == "$workspace" || "$target" == "$workspace/"* ]] || exit 2
[[ "$STRICT" == true || "$STRICT" == false ]] || exit 2
temp=$(mktemp -d "$RUNNER_TEMP/repopeek.XXXXXXXX")
trap 'rm -rf -- "$temp"' EXIT
cd "$temp"
mkdir -p scripts apps/cli apps/browser-extension packages/scanner
cp "$GITHUB_ACTION_PATH"/{package.json,package-lock.json,LICENSE} .
cp "$GITHUB_ACTION_PATH/scripts/notices.mjs" scripts/
cp "$GITHUB_ACTION_PATH"/apps/cli/{build.mjs,main.ts} apps/cli/
cp "$GITHUB_ACTION_PATH"/apps/browser-extension/package.json apps/browser-extension/
cp -R "$GITHUB_ACTION_PATH"/packages/scanner/{package.json,src} packages/scanner/
npm ci --ignore-scripts --no-fund --no-audit --workspace=@repopeek/scanner --workspace=@repopeek/browser-extension
node apps/cli/build.mjs
args=(--summary --fail-on "$THRESHOLD")
if [[ "$STRICT" == true ]]; then args+=(--strict); fi
node apps/cli/dist/repopeek.cjs "${args[@]}" -- "$target"
