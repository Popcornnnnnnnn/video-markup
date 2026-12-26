#!/usr/bin/env bash
set -euo pipefail

usage() {
  echo "Usage: $0 [--check] /path/to/t3code" >&2
  exit 2
}

check=false
if [[ ${1:-} == --check ]]; then
  check=true
  shift
fi
[[ $# == 1 ]] || usage

package="$(cd "$(dirname "$0")" && pwd)"
root="$(cd "$1" && pwd)"
target="$root/apps/web/src/plugins/video-markup"
patch="$package/host.patch"
[[ -f "$root/apps/web/src/components/ChatMarkdown.tsx" ]] || {
  echo "Expected a T3 Code source checkout with apps/web/src." >&2
  exit 1
}

apply=true
if git -C "$root" apply --reverse --check "$patch" 2>/dev/null; then
  apply=false
elif ! git -C "$root" apply --check "$patch"; then
  echo "Host patch conflict. Use a clean supported checkout or review host.patch manually." >&2
  exit 1
fi

for path in "$root/apps/web/src/plugins" "$target"; do
  if [[ -L "$path" ]]; then
    echo "Refusing to write through a symlink: $path" >&2
    exit 1
  fi
done
sources=("$package"/src/*.ts "$package"/src/*.tsx)
for source in "${sources[@]}"; do
  dest="$target/${source##*/}"
  if [[ -L "$dest" ]] || { [[ -e "$dest" ]] && ! cmp -s "$source" "$dest"; }; then
    echo "Existing plugin file differs. Save your changes and move the previous plugin aside: $dest" >&2
    exit 1
  fi
done

if $check; then
  echo "Host and plugin checks passed. No files changed."
  exit 0
fi

mkdir -p "$target"
if $apply; then git -C "$root" apply "$patch"; fi
for source in "${sources[@]}"; do
  dest="$target/${source##*/}"
  if [[ ! -e "$dest" ]]; then cp "$source" "$dest"; fi
done
echo "Video Markup installed in $target. Build apps/web and select its dist directory in T3 Code."
