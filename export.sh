#!/usr/bin/env bash
# Rewrites overlay/ and patches/ from a T3 Code checkout that has the Copse commits on top of
# the release named in UPSTREAM_VERSION. Usage: ./export.sh ~/t3code-fork
set -euo pipefail
[[ $# -eq 1 ]] || { echo "Usage: $0 <checkout>" >&2; exit 1; }
src=$(realpath "$1")
cd "$(dirname "$0")"
tag="v$(<UPSTREAM_VERSION)"
paths=(apps/web packages/client-runtime)
# These replace upstream's logo files, so they travel whole and never as a diff of the original.
brand='^apps/web/(public/.*\.(png|ico)|src/components/T3(Wordmark|AppIcon)\.tsx)$'
mapfile -t added < <(git -C "$src" diff --name-only --diff-filter=A "$tag" HEAD -- "${paths[@]}")
mapfile -t replaced < <(git -C "$src" diff --name-only --diff-filter=M "$tag" HEAD -- "${paths[@]}" | grep -E "$brand")
mapfile -t edited < <(git -C "$src" diff --name-only --diff-filter=M "$tag" HEAD -- "${paths[@]}" | grep -vE "$brand")
rm -rf overlay
mkdir -p overlay
git -C "$src" archive HEAD -- "${added[@]}" "${replaced[@]}" | tar -x -C overlay
git -C "$src" -c diff.suppressBlankEmpty=true diff "$tag" HEAD -- "${edited[@]}" > patches/hooks.patch
echo "overlay: $((${#added[@]} + ${#replaced[@]})) files, patch: ${#edited[@]} files"
