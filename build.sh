#!/usr/bin/env bash
# Builds the Copse web UI into dist/ from the T3 Code release named in UPSTREAM_VERSION.
set -euo pipefail
cd "$(dirname "$0")"
root=$PWD
version=$(<UPSTREAM_VERSION)
src=".build/t3code-$version"
if [[ ! -d $src/.git ]]; then
  git clone --quiet --depth 1 --branch "v$version" https://github.com/pingdotgg/t3code.git "$src"
fi
cd "$src"
git reset --quiet --hard
git clean --quiet -fd
cp -R "$root/overlay/." .
git apply "$root/patches/hooks.patch"
npx -y "$(node -p 'require("./package.json").packageManager.split("+")[0]')" install --frozen-lockfile \
  --filter '@t3tools/web...' --filter '@t3tools/monorepo'
cd apps/web
../../node_modules/.bin/vp test run --project unit src/components/agents
../../node_modules/.bin/vp build
rm -rf "$root/dist"
cp -R dist "$root/dist"
echo "Built $root/dist"
