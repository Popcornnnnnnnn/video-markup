#!/usr/bin/env bash
set -euo pipefail

if [[ $# -lt 1 ]]; then
  echo "Usage: ./install.sh /path/to/t3code-checkout" >&2
  exit 1
fi

T3_DIR="$(cd "$1" && pwd)"
PLUGIN_SRC="$(cd "$(dirname "$0")/src" && pwd)"
TARGET_DIR="$T3_DIR/apps/web/src/plugins/video-markup"

if [[ ! -d "$T3_DIR/apps/web/src" ]]; then
  echo "Error: $T3_DIR does not look like a T3 Code checkout (missing apps/web/src)." >&2
  exit 1
fi

mkdir -p "$TARGET_DIR"
cp "$PLUGIN_SRC/frameCapture.ts" "$PLUGIN_SRC/videoMarkupStore.ts" "$PLUGIN_SRC/VideoMarkupPlayer.tsx" "$TARGET_DIR/"

echo "Installed video-markup plugin files into: $TARGET_DIR"
echo "Next: follow integrations/t3-code/README.md to wire MediaVideoPlayer, ChatMarkdownMedia, ChatMarkdown, and ExpandedImageDialog, then build apps/web and select View -> Use Custom Frontend... in T3 Code."
